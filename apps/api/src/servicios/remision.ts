import { z } from 'zod';
import { prisma } from '../db.js';
import { descifrarTexto } from '../cifrado.js';
import { HttpError } from '../http.js';
import { generarCDC, generarCodigoSeguridad } from '../sifen/cdc.js';
import { calcularDocumento, type ItemEntrada } from '../sifen/calculos.js';
import { calcularDV } from '../sifen/dv.js';
import {
  agregarQR,
  construirXmlFactura,
  MODALIDADES_TRANSPORTE,
  MOTIVOS_NR,
  RESPONSABLES_FLETE,
  RESPONSABLES_NR,
  type DatosFactura,
  type DatosRemision,
  type Receptor,
} from '../sifen/xml.js';
import { firmarXml } from '../sifen/firma.js';
import { generarUrlQR } from '../sifen/qr.js';
import { ambienteSeguro, certificadoDe, conDevolucion, enviarDocumento, tomarNumero, receptorSchema } from './emision.js';

/** Fecha AAAA-MM-DD a mediodía UTC (así no cambia de día en hora de Paraguay). */
const dia = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha AAAA-MM-DD')
  .transform((s) => new Date(`${s}T12:00:00Z`));

const lugarSchema = z.object({
  direccion: z.string().min(1).max(255),
  numeroCasa: z.string().max(6).nullish(),
  departamentoCodigo: z.coerce.number().int().positive(),
  departamentoDesc: z.string().min(1).max(16),
  ciudadCodigo: z.coerce.number().int().positive(),
  ciudadDesc: z.string().min(1).max(30),
  telefono: z.string().max(20).nullish(),
});

export const remisionSchema = z.object({
  // Origen opcional: una factura aprobada (copia cliente e ítems)
  documentoOrigenId: z.string().optional(),
  clienteId: z.string().optional(),
  receptor: receptorSchema.optional(),
  items: z
    .array(
      z.object({
        productoId: z.string().optional(),
        codigo: z.string().max(50).optional(),
        descripcion: z.string().max(2000).optional(),
        unidadMedida: z.number().int().optional(),
        cantidad: z.number().positive(),
      }),
    )
    .min(1)
    .max(999)
    .optional(),
  motivo: z.coerce.number().int().refine((v) => v in MOTIVOS_NR, 'Motivo de traslado inválido'),
  motivoOtro: z.string().min(5).max(60).optional(),
  responsable: z.coerce.number().int().refine((v) => v in RESPONSABLES_NR, 'Responsable de emisión inválido').default(1),
  kmRecorridos: z.coerce.number().int().positive('Indique los km estimados del recorrido'),
  fechaFuturaFactura: dia.optional(),
  traslado: z.object({
    tipoTransporte: z.union([z.literal(1), z.literal(2)]),
    modalidad: z.coerce.number().int().refine((v) => v in MODALIDADES_TRANSPORTE, 'Modalidad inválida').default(1),
    responsableFlete: z.coerce.number().int().refine((v) => v in RESPONSABLES_FLETE, 'Responsable del flete inválido'),
    fechaInicio: dia,
    fechaFin: dia,
    salida: lugarSchema.optional(), // por defecto, la dirección de la empresa
    entrega: lugarSchema,
    vehiculo: z.object({
      tipo: z.string().min(1).max(10),
      marca: z.string().min(1).max(10),
      tipoIdentificacion: z.union([z.literal(1), z.literal(2)]).default(2),
      numero: z.string().min(1).max(20),
    }),
    transportista: z.object({
      contribuyente: z.boolean(),
      nombre: z.string().min(1).max(60),
      ruc: z.string().regex(/^\d{1,8}$/, 'RUC del transportista sin DV').nullish(),
      dv: z.number().int().min(0).max(9).nullish(),
      tipoDocIdentidad: z.number().int().nullish(),
      numeroDocumento: z.string().max(20).nullish(),
      domicilioFiscal: z.string().min(1).max(150),
      chofer: z.object({
        documento: z.string().min(1).max(20),
        nombre: z.string().min(1).max(60),
        direccion: z.string().min(1).max(255),
      }),
    }),
  }),
  infoAdicional: z.string().max(3000).optional(),
  notificarMail: z.boolean().optional(),
  enviar: z.boolean().default(false),
}).superRefine((d, ctx) => {
  if (d.motivo === 1 && !d.documentoOrigenId && !d.fechaFuturaFactura)
    ctx.addIssue({ code: 'custom', path: ['fechaFuturaFactura'], message: 'Traslado por ventas sin factura: indique la fecha prevista de emisión de la factura' });
  if (d.motivo === 99 && !d.motivoOtro)
    ctx.addIssue({ code: 'custom', path: ['motivoOtro'], message: 'Con motivo "Otro" describa el motivo del traslado' });
  if (d.traslado.fechaFin < d.traslado.fechaInicio)
    ctx.addIssue({ code: 'custom', path: ['traslado', 'fechaFin'], message: 'El fin del traslado no puede ser anterior al inicio' });
  const tr = d.traslado.transportista;
  if (tr.contribuyente && !tr.ruc) ctx.addIssue({ code: 'custom', path: ['traslado', 'transportista', 'ruc'], message: 'RUC del transportista requerido' });
  if (!tr.contribuyente && !tr.numeroDocumento)
    ctx.addIssue({ code: 'custom', path: ['traslado', 'transportista', 'numeroDocumento'], message: 'Documento del transportista requerido' });
  if (!d.documentoOrigenId && !d.items) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Indique los ítems a trasladar o una factura de origen' });
  if (!d.documentoOrigenId && !d.clienteId && !d.receptor)
    ctx.addIssue({ code: 'custom', path: ['receptor'], message: 'Indique el destinatario (cliente) o una factura de origen' });
});
export type RemisionInput = z.infer<typeof remisionSchema>;

export async function emitirRemision(empresaId: string, input: RemisionInput) {
  const empresa = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } });
  const cert = certificadoDe(empresa);
  if (!empresa.cscCifrado) throw new HttpError(400, 'La empresa no tiene CSC configurado');
  const cscCifrado = empresa.cscCifrado; // validado arriba (se usa dentro de la emisión)
  const ambiente = ambienteSeguro(empresa);

  // Factura de origen (opcional)
  let origen: Awaited<ReturnType<typeof prisma.documento.findFirst>> = null;
  let datosOrigen: { receptor: Receptor; calculo: { items: ItemEntrada[] } } | null = null;
  if (input.documentoOrigenId) {
    origen = await prisma.documento.findFirst({ where: { id: input.documentoOrigenId, empresaId } });
    if (!origen) throw new HttpError(404, 'Factura de origen no encontrada');
    if (origen.tipoDocumento !== 1 || !['aprobado', 'aprobado_obs'].includes(origen.estado))
      throw new HttpError(409, 'La nota de remisión se asocia a una factura aprobada por SIFEN');
    datosOrigen = JSON.parse(origen.datosJson);
  }

  // Destinatario
  let receptor: Receptor;
  if (input.clienteId) {
    const c = await prisma.cliente.findFirst({ where: { id: input.clienteId, empresaId } });
    if (!c) throw new HttpError(404, 'Cliente no encontrado');
    receptor = c;
  } else if (input.receptor) {
    const r = input.receptor;
    receptor = { ...r, dv: r.contribuyente && r.ruc ? (r.dv ?? calcularDV(r.ruc)) : r.dv };
  } else {
    receptor = datosOrigen!.receptor;
  }

  // Traslado entre locales: el destinatario es la misma empresa. Si no, SIFEN rechaza (2606) y el
  // número ya quedaría usado: se valida antes de tomarlo.
  if (input.motivo === 7 && !(receptor.contribuyente && receptor.ruc?.split('-')[0] === empresa.ruc))
    throw new HttpError(400, `Traslado entre locales de la empresa (motivo 7): el destinatario debe ser la misma empresa (RUC ${empresa.ruc}-${empresa.dv})`);

  // SIFEN exige dirección del destinatario (con departamento y ciudad) en la remisión:
  // si el cliente no la tiene cargada, se toma la del lugar de entrega
  const ent = input.traslado.entrega;
  receptor = receptor.direccion
    ? { ...receptor, departamentoCodigo: receptor.departamentoCodigo ?? ent.departamentoCodigo, departamentoDesc: receptor.departamentoDesc ?? ent.departamentoDesc, ciudadCodigo: receptor.ciudadCodigo ?? ent.ciudadCodigo, ciudadDesc: receptor.ciudadDesc ?? ent.ciudadDesc }
    : { ...receptor, direccion: ent.direccion, numeroCasa: ent.numeroCasa, departamentoCodigo: ent.departamentoCodigo, departamentoDesc: ent.departamentoDesc, ciudadCodigo: ent.ciudadCodigo, ciudadDesc: ent.ciudadDesc };

  // Ítems (solo descripción y cantidad: la remisión no lleva precios)
  const entradas: ItemEntrada[] = input.items
    ? await Promise.all(
        input.items.map(async (it, i) => {
          if (it.productoId) {
            const p = await prisma.producto.findFirst({ where: { id: it.productoId, empresaId } });
            if (!p) throw new HttpError(404, `Producto del ítem ${i + 1} no encontrado`);
            return { codigo: p.codigo, descripcion: it.descripcion ?? p.descripcion, unidadMedida: p.unidadMedida, cantidad: it.cantidad, precioUnitario: 0, tasaIva: 10 as const };
          }
          if (!it.descripcion) throw new HttpError(400, `Ítem ${i + 1}: indique productoId o descripción`);
          return { codigo: it.codigo || String(i + 1), descripcion: it.descripcion, unidadMedida: it.unidadMedida ?? 77, cantidad: it.cantidad, precioUnitario: 0, tasaIva: 10 as const };
        }),
      )
    : datosOrigen!.calculo.items.map((it) => ({
        codigo: it.codigo, descripcion: it.descripcion, unidadMedida: it.unidadMedida, cantidad: it.cantidad, precioUnitario: 0, tasaIva: 10 as const,
      }));
  const calculo = calcularDocumento(entradas, 'PYG');

  const timbrado = await prisma.timbrado.findFirst({ where: { empresaId, activo: true, tipoDocumento: 7 }, orderBy: { createdAt: 'asc' } });
  if (!timbrado) throw new HttpError(400, 'No hay un timbrado activo con rango para notas de remisión (Administración → Timbrados)');
  if (timbrado.ultimoNumero >= timbrado.rangoHasta)
    throw new HttpError(400, `Se agotó el rango de notas de remisión ${timbrado.establecimiento}-${timbrado.puntoExpedicion}`);
  const numero = await tomarNumero(timbrado.id);
  // Si algo falla antes de guardar el documento, el número se devuelve (sin saltos en la numeración)
  return conDevolucion(timbrado.id, numero, async () => {

  const ahora = new Date();
  const codigoSeguridad = generarCodigoSeguridad();
  const cdc = generarCDC({
    tipoDocumento: 7,
    ruc: empresa.ruc,
    dv: empresa.dv,
    establecimiento: timbrado.establecimiento,
    puntoExpedicion: timbrado.puntoExpedicion,
    numero,
    tipoContribuyente: empresa.tipoContribuyente,
    fechaEmision: ahora,
    codigoSeguridad,
  });

  const t = input.traslado;
  const remision: DatosRemision = {
    motivo: input.motivo,
    motivoOtro: input.motivoOtro,
    responsable: input.responsable,
    kmRecorridos: input.kmRecorridos,
    fechaFuturaFactura: input.fechaFuturaFactura,
    cdcAsociado: origen?.cdc,
    traslado: {
      ...t,
      modalidad: t.modalidad as 1 | 2 | 3 | 4,
      salida: t.salida ?? {
        direccion: empresa.direccion,
        numeroCasa: empresa.numeroCasa,
        departamentoCodigo: empresa.departamentoCodigo,
        departamentoDesc: empresa.departamentoDesc,
        ciudadCodigo: empresa.ciudadCodigo,
        ciudadDesc: empresa.ciudadDesc,
        telefono: empresa.telefono,
      },
      transportista: { ...t.transportista, dv: t.transportista.contribuyente && t.transportista.ruc ? (t.transportista.dv ?? calcularDV(t.transportista.ruc)) : null },
    },
  };

  const datos: DatosFactura = {
    cdc, codigoSeguridad, fechaEmision: ahora, fechaFirma: ahora, timbrado, numero,
    emisor: empresa, receptor, tipoTransaccion: 1, condicion: 1, calculo,
    infoAdicional: input.infoAdicional, tipoDocumento: 7, remision,
  };
  const { xml: firmado, digestValue } = firmarXml(construirXmlFactura(datos), cert);
  const qrUrl = generarUrlQR({
    ambiente, cdc, fechaEmision: ahora,
    receptorId: receptor.contribuyente ? receptor.ruc! : receptor.numeroDocumento || '0',
    esContribuyente: receptor.contribuyente,
    totalGeneral: 0, totalIva: 0, cantidadItems: calculo.items.length, digestValue,
    idCsc: empresa.idCsc, csc: descifrarTexto(cscCifrado), decimales: 0,
  });

  const doc = await prisma.documento.create({
    data: {
      empresaId,
      timbradoId: timbrado.id,
      tipoDocumento: 7,
      documentoOrigenId: origen?.id,
      numero,
      numeroCompleto: `${timbrado.establecimiento}-${timbrado.puntoExpedicion}-${String(numero).padStart(7, '0')}`,
      cdc,
      codigoSeguridad,
      fechaEmision: ahora,
      notificarMail: input.notificarMail ?? null,
      receptorNombre: receptor.razonSocial,
      receptorDoc: receptor.contribuyente ? `${receptor.ruc}-${receptor.dv}` : receptor.numeroDocumento || '0',
      moneda: 'PYG',
      totalGeneral: 0,
      totalIva: 0,
      xmlFirmado: agregarQR(firmado, qrUrl),
      qrUrl,
      datosJson: JSON.stringify({
        emisor: { ...empresa, cscCifrado: undefined, certificadoCifrado: undefined, certPasswordCifrado: undefined, apiKeyHash: undefined },
        receptor,
        calculo,
        timbrado: { numero: timbrado.numero, fechaInicio: timbrado.fechaInicio },
        infoAdicional: input.infoAdicional,
        remision: {
          ...remision,
          motivoDesc: input.motivo === 99 ? input.motivoOtro : MOTIVOS_NR[input.motivo],
          responsableDesc: RESPONSABLES_NR[input.responsable],
          modalidadDesc: MODALIDADES_TRANSPORTE[t.modalidad],
          fleteDesc: RESPONSABLES_FLETE[t.responsableFlete],
          numeroAsociado: origen?.numeroCompleto,
        },
      }),
    },
  });

  return input.enviar ? enviarDocumento(empresaId, doc.id) : doc;
  });
}
