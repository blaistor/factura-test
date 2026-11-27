import { z } from 'zod';
import type { Documento, Timbrado } from '@prisma/client';
import { prisma } from '../db.js';
import { descifrarTexto } from '../cifrado.js';
import { HttpError } from '../http.js';
import { generarCDC, generarCodigoSeguridad, validarCDC } from '../sifen/cdc.js';
import { calcularDocumento, type ItemCalculado, type ItemEntrada } from '../sifen/calculos.js';
import { agregarQR, construirXmlFactura, MOTIVOS_NC, type DatosFactura, type DocumentoImpreso, type Receptor } from '../sifen/xml.js';
import { firmarXml } from '../sifen/firma.js';
import { generarUrlQR } from '../sifen/qr.js';
import {
  ambienteSeguro,
  certificadoDe,
  conDevolucion,
  enviarDocumento,
  itemSchema,
  receptorSchema,
  reservarNumero,
  resolverItems,
  resolverReceptor,
  tomarNumero,
} from './emision.js';

/**
 * Nota de crédito electrónica (tipo 5). Tres formas de indicar la factura que se acredita:
 *  - documentoOrigenId: factura emitida y aprobada en KuatiaHub. Los ítems salen de ella
 *    (se elige cuáles y qué cantidad) y se controla el saldo sin acreditar.
 *  - cdcAsociado: factura electrónica emitida fuera de KuatiaHub (por ejemplo, con el sistema
 *    anterior). Se envían receptor e ítems completos, como en una factura.
 *  - documentoImpreso: factura preimpresa (timbrado, establecimiento, punto, número y fecha).
 *    También con receptor e ítems completos.
 */
const codigo3 = (campo: string) => z.string().regex(/^\d{3}$/, `${campo}: 3 dígitos, ej: 001`);

export const documentoImpresoSchema = z.object({
  timbrado: z.string().regex(/^\d{8}$/, 'documentoImpreso.timbrado: 8 dígitos'),
  establecimiento: codigo3('documentoImpreso.establecimiento'),
  puntoExpedicion: codigo3('documentoImpreso.puntoExpedicion'),
  numero: z.number().int().min(1).max(9999999),
  fecha: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'documentoImpreso.fecha: formato AAAA-MM-DD'),
});

/** Ítem de la nota: por índice de la factura de KuatiaHub, o completo (factura externa o impresa). */
const itemNotaSchema = itemSchema.extend({
  indice: z.number().int().min(0).optional(),
  precioUnitario: z.number().positive().optional(),
});

export const notaCreditoSchema = z
  .object({
    documentoOrigenId: z.string().min(1).optional(),
    cdcAsociado: z.string().transform((s) => s.replace(/\s/g, '')).optional(),
    documentoImpreso: documentoImpresoSchema.optional(),
    motivo: z.coerce.number().int().refine((v) => v in MOTIVOS_NC, 'Motivo inválido (1 a 8)'),
    // Con documentoOrigenId: si no se indican ítems se acredita la factura completa
    items: z.array(itemNotaSchema).min(1, 'La nota de crédito debe tener al menos un ítem').max(999).optional(),
    // Factura externa o impresa: cliente y moneda de la nota
    clienteId: z.string().optional(),
    receptor: receptorSchema.optional(),
    moneda: z.enum(['PYG', 'USD']).default('PYG'),
    tipoCambio: z.number().positive().optional(),
    tipoTransaccion: z.number().int().min(1).max(3).optional(),
    // Caja y número del ERP (opcionales, como en la factura)
    establecimiento: codigo3('Establecimiento').optional(),
    puntoExpedicion: codigo3('Punto de expedición').optional(),
    numero: z.number({ invalid_type_error: 'numero: debe ser un número entero, ej: 1234' }).int('numero: sin decimales').min(1).max(9999999).optional(),
    infoAdicional: z.string().max(3000).optional(),
    notificarMail: z.boolean().optional(),
    enviar: z.boolean().default(false),
  })
  .superRefine((n, ctx) => {
    const formas = [n.documentoOrigenId, n.cdcAsociado, n.documentoImpreso].filter((x) => x !== undefined).length;
    if (formas !== 1)
      ctx.addIssue({ code: 'custom', path: ['documentoOrigenId'], message: 'Indique la factura que se acredita: documentoOrigenId, cdcAsociado o documentoImpreso (solo uno)' });
    if (n.cdcAsociado !== undefined && !validarCDC(n.cdcAsociado))
      ctx.addIssue({ code: 'custom', path: ['cdcAsociado'], message: 'cdcAsociado: CDC inválido (44 dígitos con dígito verificador correcto)' });
    if (n.documentoOrigenId) {
      if (n.items?.some((it) => it.indice === undefined))
        ctx.addIssue({ code: 'custom', path: ['items'], message: 'Con documentoOrigenId cada ítem indica "indice" (posición en la factura, desde 0) y "cantidad"' });
    } else if (formas === 1) {
      if (!n.receptor && !n.clienteId) ctx.addIssue({ code: 'custom', path: ['receptor'], message: 'Indique el receptor (o clienteId) de la nota de crédito' });
      if (!n.items) ctx.addIssue({ code: 'custom', path: ['items'], message: 'Indique los ítems que se acreditan (descripcion, cantidad, precioUnitario, tasaIva)' });
      if (n.moneda !== 'PYG' && !n.tipoCambio) ctx.addIssue({ code: 'custom', path: ['tipoCambio'], message: 'Tipo de cambio requerido para moneda extranjera' });
    }
  });
export type NotaCreditoInput = z.infer<typeof notaCreditoSchema>;

/** Estados de nota de crédito que cuentan como acreditado (no rechazadas ni canceladas). */
const NC_VIGENTE = ['generado', 'enviado', 'aprobado', 'aprobado_obs', 'error_envio'];

/** Total ya acreditado de una factura (otras notas de crédito vigentes). */
export async function acreditadoDe(documentoOrigenId: string, excluirId?: string) {
  const r = await prisma.documento.aggregate({
    where: { documentoOrigenId, tipoDocumento: 5, estado: { in: NC_VIGENTE }, ...(excluirId ? { id: { not: excluirId } } : {}) },
    _sum: { totalGeneral: true },
  });
  return r._sum.totalGeneral ?? 0;
}

/** Datos de la factura asociada, ya resueltos según la forma en que se indicó. */
interface Asociado {
  origen: Documento | null; // factura de KuatiaHub (si la hay)
  receptor: Receptor;
  entradas: ItemEntrada[];
  moneda: string;
  tipoCambio?: number;
  tipoTransaccion: number;
  cdcAsociado?: string;
  impreso?: DocumentoImpreso;
  numeroAsociado: string;
  fechaAsociado?: string | Date;
}

/** Número (EEE-PPP-NNNNNNN) y fecha de emisión que contiene un CDC. */
export function datosDeCdc(cdc: string) {
  return {
    numero: `${cdc.slice(11, 14)}-${cdc.slice(14, 17)}-${cdc.slice(17, 24)}`,
    fecha: `${cdc.slice(25, 29)}-${cdc.slice(29, 31)}-${cdc.slice(31, 33)}`,
  };
}

/** Factura de KuatiaHub: los ítems salen de ella. */
async function desdeFacturaKuatiaHub(origen: Documento, input: NotaCreditoInput): Promise<Asociado> {
  if (origen.tipoDocumento !== 1) throw new HttpError(400, 'La nota de crédito se emite sobre una factura');
  if (!['aprobado', 'aprobado_obs'].includes(origen.estado))
    throw new HttpError(409, 'La factura debe estar aprobada por SIFEN para emitirle una nota de crédito');
  const datosOrigen = JSON.parse(origen.datosJson);
  // SIFEN rechaza (1331) la nota de crédito si la factura fue a un consumidor final sin identificar
  if (esInnominado(datosOrigen.receptor))
    throw new HttpError(400, 'No se puede emitir una nota de crédito sobre una factura a "Sin Nombre": SIFEN exige un receptor identificado (rechazo 1331). Si está dentro del plazo, cancele la factura y emítala de nuevo con el cliente identificado.');
  const itemsOrigen: ItemCalculado[] = datosOrigen.calculo.items;
  const moneda: string = datosOrigen.calculo.moneda;
  if (moneda !== 'PYG' && !datosOrigen.tipoCambio)
    throw new HttpError(400, 'La factura no tiene guardado el tipo de cambio; no se puede acreditar');

  // Ítems a acreditar (por defecto, todos con su cantidad y precio)
  const seleccion = input.items ?? itemsOrigen.map((it, indice) => ({ indice, cantidad: it.cantidad, precioUnitario: undefined }));
  const entradas: ItemEntrada[] = seleccion.map((s) => {
    const indice = s.indice!;
    const o = itemsOrigen[indice];
    if (!o) throw new HttpError(400, `El ítem ${indice + 1} no existe en la factura`);
    if (s.cantidad > o.cantidad) throw new HttpError(400, `Ítem ${indice + 1} (${o.codigo}): la cantidad supera la facturada (${o.cantidad})`);
    if (s.precioUnitario !== undefined && s.precioUnitario > o.precioUnitario)
      throw new HttpError(400, `Ítem ${indice + 1} (${o.codigo}): el precio supera el facturado (${o.precioUnitario})`);
    const mismoPrecio = s.precioUnitario === undefined || s.precioUnitario === o.precioUnitario;
    return {
      codigo: o.codigo,
      descripcion: o.descripcion,
      unidadMedida: o.unidadMedida,
      cantidad: s.cantidad,
      precioUnitario: s.precioUnitario ?? o.precioUnitario,
      descuentoUnitario: mismoPrecio ? o.descuentoUnitario : 0,
      tasaIva: o.tasaIva,
      codigoBarras: o.codigoBarras,
    };
  });
  return {
    origen,
    receptor: datosOrigen.receptor,
    entradas,
    moneda,
    tipoCambio: datosOrigen.tipoCambio,
    tipoTransaccion: datosOrigen.tipoTransaccion ?? 1,
    cdcAsociado: origen.cdc,
    numeroAsociado: origen.numeroCompleto,
    fechaAsociado: origen.fechaEmision,
  };
}

/** Factura externa (por CDC) o impresa: receptor e ítems vienen en la solicitud. */
async function desdeDatosEnviados(empresaId: string, input: NotaCreditoInput, origen: Documento | null): Promise<Asociado> {
  const receptor = await resolverReceptor(empresaId, { clienteId: input.clienteId, receptor: input.receptor });
  if (esInnominado(receptor))
    throw new HttpError(400, 'La nota de crédito necesita un receptor identificado (RUC o documento): SIFEN rechaza las notas a "Sin Nombre" (1331)');
  if (input.items!.some((it) => it.indice !== undefined))
    throw new HttpError(400, 'Con cdcAsociado o documentoImpreso los ítems van completos (descripcion, cantidad, precioUnitario, tasaIva), sin "indice"');
  const entradas = await resolverItems(empresaId, { items: input.items! });
  const di = input.documentoImpreso;
  const delCdc = input.cdcAsociado ? datosDeCdc(input.cdcAsociado) : undefined;
  return {
    origen,
    receptor,
    entradas,
    moneda: input.moneda,
    tipoCambio: input.moneda !== 'PYG' ? input.tipoCambio : undefined,
    tipoTransaccion: input.tipoTransaccion ?? 1,
    cdcAsociado: input.cdcAsociado,
    impreso: di,
    numeroAsociado: origen?.numeroCompleto ?? (di ? `${di.establecimiento}-${di.puntoExpedicion}-${String(di.numero).padStart(7, '0')}` : delCdc!.numero),
    fechaAsociado: origen?.fechaEmision ?? di?.fecha ?? delCdc?.fecha,
  };
}

/** Rango de notas de crédito: el de la caja indicada o el primero activo. */
async function timbradoNC(empresaId: string, input: NotaCreditoInput): Promise<Timbrado> {
  const timbrado = await prisma.timbrado.findFirst({
    where: {
      empresaId, activo: true, tipoDocumento: 5,
      ...(input.establecimiento ? { establecimiento: input.establecimiento } : {}),
      ...(input.puntoExpedicion ? { puntoExpedicion: input.puntoExpedicion } : {}),
    },
    orderBy: { createdAt: 'asc' },
  });
  if (!timbrado)
    throw new HttpError(400, input.establecimiento || input.puntoExpedicion
      ? `No hay un timbrado activo para notas de crédito en la caja ${input.establecimiento ?? '(cualquier establecimiento)'}-${input.puntoExpedicion ?? '(cualquier punto)'}`
      : 'No hay un timbrado activo con rango para notas de crédito (Administración → Timbrados)');
  if (!input.numero && timbrado.ultimoNumero >= timbrado.rangoHasta)
    throw new HttpError(400, `Se agotó el rango de notas de crédito ${timbrado.establecimiento}-${timbrado.puntoExpedicion}`);
  return timbrado;
}

export async function emitirNotaCredito(empresaId: string, input: NotaCreditoInput) {
  const empresa = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } });
  const cert = certificadoDe(empresa);
  if (!empresa.cscCifrado) throw new HttpError(400, 'La empresa no tiene CSC configurado');
  const cscCifrado = empresa.cscCifrado; // validado arriba (se usa dentro de la emisión)
  const ambiente = ambienteSeguro(empresa);

  let a: Asociado;
  if (input.documentoOrigenId) {
    const origen = await prisma.documento.findFirst({ where: { id: input.documentoOrigenId, empresaId } });
    if (!origen) throw new HttpError(404, 'Factura de origen no encontrada');
    a = await desdeFacturaKuatiaHub(origen, input);
  } else {
    let origen: Documento | null = null;
    if (input.cdcAsociado) {
      const cdc = input.cdcAsociado;
      if (cdc.slice(0, 2) !== '01') throw new HttpError(400, 'cdcAsociado: el CDC no es de una factura electrónica (debe empezar con 01)');
      if (Number(cdc.slice(2, 10)) !== Number(empresa.ruc))
        throw new HttpError(400, `cdcAsociado: el CDC es de otro emisor (RUC ${Number(cdc.slice(2, 10))}); debe ser una factura de ${empresa.ruc}-${empresa.dv}`);
      // Si la factura sí está en KuatiaHub se vincula y se controla su saldo
      origen = await prisma.documento.findFirst({ where: { empresaId, cdc } });
      if (origen && !['aprobado', 'aprobado_obs'].includes(origen.estado))
        throw new HttpError(409, `La factura ${origen.numeroCompleto} está en B-Factura en estado ${origen.estado}: debe estar aprobada por SIFEN para acreditarla`);
    }
    a = await desdeDatosEnviados(empresaId, input, origen);
    if (origen && a.moneda !== origen.moneda)
      throw new HttpError(400, `La moneda de la nota (${a.moneda}) no coincide con la de la factura ${origen.numeroCompleto} (${origen.moneda})`);
  }
  const calculo = calcularDocumento(a.entradas, a.moneda);

  // No se puede acreditar más de lo facturado (sumando otras notas de crédito); solo se puede
  // controlar si la factura está en KuatiaHub
  if (a.origen) {
    const yaAcreditado = await acreditadoDe(a.origen.id);
    const disponible = Math.round((a.origen.totalGeneral - yaAcreditado) * 100) / 100;
    if (calculo.totales.totalGeneral > disponible + 0.001)
      throw new HttpError(400, `El total (${calculo.totales.totalGeneral}) supera el saldo de la factura sin acreditar (${disponible})`);
  }

  const timbrado = await timbradoNC(empresaId, input);
  // Numeración: la del ERP si la envía; si no, correlativa
  const anterior = input.numero ? await reservarNumero(timbrado.id, input.numero, 'La nota de crédito') : undefined;
  const numero = input.numero ?? (await tomarNumero(timbrado.id));
  // Si algo falla antes de guardar el documento, el número se devuelve (sin saltos en la numeración)
  return conDevolucion(timbrado.id, numero, async () => {

  const receptor = a.receptor;
  const ahora = new Date();
  const codigoSeguridad = generarCodigoSeguridad();
  const cdc = generarCDC({
    tipoDocumento: 5,
    ruc: empresa.ruc,
    dv: empresa.dv,
    establecimiento: timbrado.establecimiento,
    puntoExpedicion: timbrado.puntoExpedicion,
    numero,
    tipoContribuyente: empresa.tipoContribuyente,
    fechaEmision: ahora,
    codigoSeguridad,
  });

  const notaCredito = { motivo: input.motivo, cdcAsociado: a.cdcAsociado ?? null, impreso: a.impreso ?? null };
  const datos: DatosFactura = {
    cdc,
    codigoSeguridad,
    fechaEmision: ahora,
    fechaFirma: ahora,
    timbrado,
    numero,
    emisor: empresa,
    receptor,
    tipoTransaccion: a.tipoTransaccion,
    condicion: 1,
    tipoCambio: a.tipoCambio,
    calculo,
    infoAdicional: input.infoAdicional,
    tipoDocumento: 5,
    notaCredito,
  };

  const { xml: firmado, digestValue } = firmarXml(construirXmlFactura(datos), cert);
  const qrUrl = generarUrlQR({
    ambiente,
    cdc,
    fechaEmision: ahora,
    receptorId: receptor.contribuyente ? receptor.ruc! : receptor.numeroDocumento || '0',
    esContribuyente: receptor.contribuyente,
    totalGeneral: calculo.totales.totalGeneral,
    totalIva: calculo.totales.totalIva,
    cantidadItems: calculo.items.length,
    digestValue,
    idCsc: empresa.idCsc,
    csc: descifrarTexto(cscCifrado),
    decimales: calculo.decimales,
  });

  const doc = await prisma.documento.create({
    data: {
      empresaId,
      timbradoId: timbrado.id,
      tipoDocumento: 5,
      documentoOrigenId: a.origen?.id ?? null,
      numero,
      numeroCompleto: `${timbrado.establecimiento}-${timbrado.puntoExpedicion}-${String(numero).padStart(7, '0')}`,
      cdc,
      codigoSeguridad,
      fechaEmision: ahora,
      notificarMail: input.notificarMail ?? null,
      receptorNombre: receptor.razonSocial,
      receptorDoc: receptor.contribuyente ? `${receptor.ruc}-${receptor.dv}` : receptor.numeroDocumento || '0',
      moneda: a.moneda,
      totalGeneral: calculo.totales.totalGeneral,
      totalIva: calculo.totales.totalIva,
      xmlFirmado: agregarQR(firmado, qrUrl),
      qrUrl,
      datosJson: JSON.stringify({
        emisor: { ...empresa, cscCifrado: undefined, certificadoCifrado: undefined, certPasswordCifrado: undefined, apiKeyHash: undefined },
        receptor,
        calculo,
        timbrado: { numero: timbrado.numero, fechaInicio: timbrado.fechaInicio },
        tipoCambio: a.tipoCambio,
        tipoTransaccion: a.tipoTransaccion,
        infoAdicional: input.infoAdicional,
        notaCredito: {
          ...notaCredito,
          motivoDesc: MOTIVOS_NC[input.motivo],
          numeroAsociado: a.numeroAsociado,
          fechaAsociado: a.fechaAsociado,
        },
      }),
    },
  });

  return input.enviar ? enviarDocumento(empresaId, doc.id) : doc;
  }, anterior);
}

/** Receptor no identificado (consumidor final "Sin Nombre"): SIFEN no admite notas de crédito sobre esas facturas. */
export function esInnominado(r: { contribuyente?: boolean; tipoDocIdentidad?: number | null; numeroDocumento?: string | null } | undefined): boolean {
  return !!r && !r.contribuyente && (r.tipoDocIdentidad === 5 || !r.numeroDocumento || r.numeroDocumento === '0');
}
