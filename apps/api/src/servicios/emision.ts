import { z } from 'zod';
import type { Documento, Empresa } from '@prisma/client';
import { prisma } from '../db.js';
import { descifrar, descifrarTexto } from '../cifrado.js';
import { HttpError } from '../http.js';
import { config } from '../config.js';
import { cargarCertificado, type Certificado } from '../sifen/certificado.js';
import { generarCDC, generarCodigoSeguridad } from '../sifen/cdc.js';
import { calcularDocumento, type ItemEntrada } from '../sifen/calculos.js';
import { calcularDV } from '../sifen/dv.js';
import { agregarQR, construirXmlFactura, textoSifen, type DatosFactura, type Receptor } from '../sifen/xml.js';
import { firmarXml } from '../sifen/firma.js';
import { generarUrlQR } from '../sifen/qr.js';
import { consultarDE, consultarLote, enviarDE, enviarEvento, enviarLoteDE } from '../sifen/soap.js';
import { construirEventoCancelacion } from '../sifen/eventos.js';
import type { Ambiente } from '../sifen/constantes.js';

// ---------- Esquemas de entrada (compartidos por el panel y la API de integración) ----------

export const receptorSchema = z
  .object({
    contribuyente: z.boolean(),
    tipoOperacion: z.number().int().min(1).max(4).default(2),
    tipoContribuyente: z.number().int().min(1).max(2).nullish(),
    ruc: z.string().regex(/^\d{1,8}$/, 'RUC sin DV, solo números').nullish(),
    dv: z.number().int().min(0).max(9).nullish(),
    tipoDocIdentidad: z.number().int().nullish(),
    numeroDocumento: z.string().max(20).nullish(),
    razonSocial: z.string().min(1).max(255),
    nombreFantasia: z.string().max(255).nullish(),
    email: z.string().email().nullish().or(z.literal('')),
    direccion: z.string().max(255).nullish(),
    numeroCasa: z.string().max(6).nullish(),
    pais: z.string().regex(/^[A-Z]{3}$/, 'País: código ISO de 3 letras, ej: BRA').nullish(),
    departamentoCodigo: z.number().int().positive().nullish(),
    departamentoDesc: z.string().max(16).nullish(),
    ciudadCodigo: z.number().int().positive().nullish(),
    ciudadDesc: z.string().max(30).nullish(),
    distritoCodigo: z.number().int().positive().nullish(),
    distritoDesc: z.string().max(30).nullish(),
  })
  .superRefine((r, ctx) => {
    if (r.contribuyente && !r.ruc) ctx.addIssue({ code: 'custom', path: ['ruc'], message: 'RUC requerido para contribuyentes' });
    if (r.contribuyente && r.ruc && r.dv != null && r.dv !== calcularDV(r.ruc))
      ctx.addIssue({ code: 'custom', path: ['dv'], message: `Dígito verificador incorrecto para el RUC ${r.ruc} (es ${calcularDV(r.ruc)})` });
    if (r.tipoOperacion === 4 && !r.direccion)
      ctx.addIssue({ code: 'custom', path: ['direccion'], message: 'Para clientes del exterior (B2F) la dirección es obligatoria' });
    if (!r.contribuyente && r.tipoDocIdentidad && r.tipoDocIdentidad !== 5 && !r.numeroDocumento)
      ctx.addIssue({ code: 'custom', path: ['numeroDocumento'], message: 'Número de documento requerido' });
  });

export const itemSchema = z.object({
  productoId: z.string().optional(),
  codigo: z.string().max(50).optional(),
  // Sin tabulaciones ni saltos de línea (SIFEN no los admite): pasan a espacio
  descripcion: z.string().max(2000).transform(textoSifen).optional(),
  unidadMedida: z.number().int().optional(),
  cantidad: z.number().positive(),
  precioUnitario: z.number().nonnegative().optional(),
  descuentoUnitario: z.number().nonnegative().optional(),
  tasaIva: z.union([z.literal(0), z.literal(5), z.literal(10)]).optional(),
  codigoBarras: z.string().trim().max(50).optional(),
});

/** Plazo máximo de un crédito (10 años). */
const PLAZO_MAX_DIAS = 3650;

const codigo3 = (campo: string) => z.string().regex(/^\d{3}$/, `${campo}: 3 dígitos, ej: 001`);

/** Pago al contado: efectivo (por defecto), cheque, tarjeta de crédito o débito, transferencia. */
export const pagoSchema = z
  .object({
    tipo: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]).default(1),
    tarjeta: z
      .object({
        denominacion: z.number().int().refine((v) => [1, 2, 3, 4, 5, 6, 99].includes(v), 'Tarjeta: 1 Visa, 2 Mastercard, 3 American Express, 4 Maestro, 5 Panal, 6 Cabal, 99 Otra').default(99),
        descripcion: z.string().max(20).nullish(),
        forma: z.union([z.literal(1), z.literal(2), z.literal(9)]).default(1),
        autorizacion: z.string().regex(/^\d{1,10}$/, 'Código de autorización: solo números, hasta 10').nullish(),
      })
      .nullish(),
    cheque: z.object({ numero: z.string().regex(/^\d{1,8}$/, 'Número de cheque: solo números, hasta 8'), banco: z.string().min(1).max(20) }).nullish(),
  })
  .transform((p) => ({
    ...p,
    // Tarjeta sin datos: "Otra", procesada por POS
    tarjeta: p.tipo === 3 || p.tipo === 4 ? p.tarjeta ?? { denominacion: 99, forma: 1 as const } : null,
    cheque: p.tipo === 2 ? p.cheque : null,
  }))
  .superRefine((p, ctx) => {
    if (p.tipo === 2 && !p.cheque) ctx.addIssue({ code: 'custom', path: ['cheque'], message: 'Pago con cheque: indique número y banco' });
  });

export const facturaSchema = z.object({
  timbradoId: z.string().optional(),
  /** Caja: establecimiento y punto de expedición (alternativa a timbradoId) */
  establecimiento: codigo3('Establecimiento').optional(),
  puntoExpedicion: codigo3('Punto de expedición').optional(),
  /** Número de la factura según el ERP (opcional). Sin él, KuatiaHub asigna el siguiente. */
  numero: z.number({ invalid_type_error: 'numero: debe ser un número entero, ej: 1234' }).int('numero: sin decimales').min(1).max(9999999).optional(),
  clienteId: z.string().optional(),
  receptor: receptorSchema.optional(),
  tipoTransaccion: z.number().int().min(1).max(3).default(1),
  condicion: z.union([z.literal(1), z.literal(2)]).default(1),
  /** Crédito: texto del plazo que va al XML (dPlazoCre), ej. "30 días". Se arma solo si se indica plazoDias o vencimiento. */
  plazoCredito: z.string().trim().max(15).optional().transform((v) => v || undefined),
  /** Crédito: plazo en días desde la fecha de emisión (hora de Paraguay). */
  plazoDias: z.number({ invalid_type_error: 'plazoDias: número entero de días' }).int('plazoDias: sin decimales').min(1, 'plazoDias: al menos 1 día').max(PLAZO_MAX_DIAS, `plazoDias: hasta ${PLAZO_MAX_DIAS} días`).optional(),
  /** Crédito: fecha de vencimiento AAAA-MM-DD. Si viene con plazoDias, deben coincidir. */
  vencimiento: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'vencimiento: fecha AAAA-MM-DD').optional(),
  pago: pagoSchema.optional(),
  moneda: z.enum(['PYG', 'USD']).default('PYG'),
  tipoCambio: z.number().positive().optional(),
  infoAdicional: z.string().max(3000).optional(),
  /** Enviar el KuDE y el XML por correo al cliente cuando SIFEN lo apruebe (sin indicar: según la empresa). */
  notificarMail: z.boolean().optional(),
  items: z.array(itemSchema, { required_error: 'La factura no tiene ítems' }).min(1, 'La factura debe tener al menos un ítem').max(999),
  enviar: z.boolean().default(false),
});

export type FacturaInput = z.infer<typeof facturaSchema>;

// ---------- Condición de venta: crédito ----------

const DIA_MS = 86_400_000;

/** Fecha AAAA-MM-DD en hora de Paraguay (UTC-3). */
export const fechaPy = (f: Date) => new Date(f.getTime() - 3 * 3600_000).toISOString().slice(0, 10);
const sumarDias = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DIA_MS).toISOString().slice(0, 10);
const diasEntre = (desde: string, hasta: string) => Math.round((Date.parse(`${hasta}T00:00:00Z`) - Date.parse(`${desde}T00:00:00Z`)) / DIA_MS);
const fechaValida = (d: string) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d);

export interface Credito {
  /** Texto que va al XML en dPlazoCre */
  plazoCredito: string;
  plazoDias?: number;
  /** AAAA-MM-DD */
  vencimiento?: string;
}

/**
 * Condiciones del crédito, validadas antes de tomar número.
 * - Contado: se descartan los datos de crédito que hayan quedado (no van al XML ni se guardan).
 * - Crédito: plazo en días y/o fecha de vencimiento; si vienen los dos deben coincidir con la fecha
 *   de emisión. Por compatibilidad, la API también acepta solo `plazoCredito` (texto libre).
 */
export function resolverCredito(
  input: Pick<FacturaInput, 'condicion' | 'plazoCredito' | 'plazoDias' | 'vencimiento'>,
  emision: Date,
): Credito | undefined {
  if (input.condicion !== 2) return undefined;
  const hoy = fechaPy(emision);
  const { plazoDias, vencimiento, plazoCredito } = input;
  const diasTexto = plazoCredito ? /^(\d{1,4})\s*d[ií]as?$/i.exec(plazoCredito)?.[1] : undefined;

  if (plazoDias === undefined && !vencimiento) {
    if (!plazoCredito) throw new HttpError(400, 'Factura a crédito: indique el plazo en días o la fecha de vencimiento');
    if (!diasTexto) return { plazoCredito }; // texto libre del ERP, ej. "Fin de mes"
    const n = Number(diasTexto);
    if (n < 1 || n > PLAZO_MAX_DIAS) throw new HttpError(400, `Factura a crédito: el plazo debe ser de 1 a ${PLAZO_MAX_DIAS} días`);
    return { plazoCredito: `${n} días`, plazoDias: n, vencimiento: sumarDias(hoy, n) };
  }

  let dias = plazoDias;
  if (vencimiento) {
    if (!fechaValida(vencimiento)) throw new HttpError(400, `Factura a crédito: la fecha de vencimiento ${vencimiento} no existe`);
    const n = diasEntre(hoy, vencimiento);
    if (n < 1) throw new HttpError(400, `Factura a crédito: el vencimiento (${vencimiento}) debe ser posterior a la fecha de emisión (${hoy})`);
    if (n > PLAZO_MAX_DIAS) throw new HttpError(400, `Factura a crédito: el plazo no puede superar ${PLAZO_MAX_DIAS} días`);
    if (dias !== undefined && dias !== n)
      throw new HttpError(400, `Factura a crédito: el plazo (${dias} días) y el vencimiento (${vencimiento}, ${n} días desde ${hoy}) no coinciden`);
    dias = n;
  }
  const n = dias!;
  if (plazoCredito && (!diasTexto || Number(diasTexto) !== n))
    throw new HttpError(400, `Factura a crédito: plazoCredito ("${plazoCredito}") no coincide con el plazo de ${n} días`);
  return { plazoCredito: `${n} días`, plazoDias: n, vencimiento: vencimiento ?? sumarDias(hoy, n) };
}

// ---------- Helpers ----------

/**
 * Ambiente SIFEN a usar. Si la empresa tiene el bloqueo "Solo ambiente de pruebas",
 * nunca devuelve producción: corta la operación antes de conectarse a SIFEN.
 */
export function ambienteSeguro(
  empresa: Pick<Empresa, 'ambiente' | 'soloPruebas'>,
  permitidos: readonly Ambiente[] = config.ambientesSifen,
): Ambiente {
  if (empresa.ambiente !== 'test' && empresa.ambiente !== 'prod') throw new HttpError(500, 'Ambiente SIFEN desconocido');
  if (empresa.soloPruebas && empresa.ambiente !== 'test')
    throw new HttpError(409, 'Bloqueado: esta empresa solo puede operar en el ambiente de pruebas de SIFEN.');
  // Candado de la instalación (SIFEN_AMBIENTES): pruebas y producción corren en instalaciones separadas
  if (!permitidos.includes(empresa.ambiente))
    throw new HttpError(
      409,
      empresa.ambiente === 'prod'
        ? 'Esta instalación es solo de PRUEBAS: no puede conectarse a SIFEN de producción. Use la instalación de producción.'
        : 'Esta instalación es de PRODUCCIÓN: no opera con SIFEN de pruebas. Quite el bloqueo "Solo ambiente de pruebas" y elija Producción en los datos del emisor.',
    );
  return empresa.ambiente;
}

export function certificadoDe(empresa: Empresa): Certificado {
  if (!empresa.certificadoCifrado || !empresa.certPasswordCifrado)
    throw new HttpError(400, 'La empresa no tiene certificado digital cargado');
  return cargarCertificado(descifrar(empresa.certificadoCifrado), descifrarTexto(empresa.certPasswordCifrado));
}

const CONSUMIDOR_FINAL: Receptor = {
  contribuyente: false,
  tipoOperacion: 2,
  tipoDocIdentidad: 5,
  numeroDocumento: '0',
  razonSocial: 'Sin Nombre',
};

export async function resolverReceptor(empresaId: string, input: Pick<FacturaInput, 'clienteId' | 'receptor'>): Promise<Receptor> {
  if (input.clienteId) {
    const c = await prisma.cliente.findFirst({ where: { id: input.clienteId, empresaId } });
    if (!c) throw new HttpError(404, 'Cliente no encontrado');
    return c;
  }
  if (input.receptor) {
    const r = input.receptor;
    return { ...r, dv: r.contribuyente && r.ruc ? (r.dv ?? calcularDV(r.ruc)) : r.dv };
  }
  return CONSUMIDOR_FINAL;
}

export async function resolverItems(empresaId: string, input: Pick<FacturaInput, 'items'>): Promise<ItemEntrada[]> {
  return Promise.all(
    input.items.map(async (it, i) => {
      if (it.productoId) {
        const p = await prisma.producto.findFirst({ where: { id: it.productoId, empresaId } });
        if (!p) throw new HttpError(404, `Producto del ítem ${i + 1} no encontrado`);
        return {
          codigo: p.codigo,
          descripcion: it.descripcion ?? p.descripcion,
          unidadMedida: p.unidadMedida,
          cantidad: it.cantidad,
          precioUnitario: it.precioUnitario ?? p.precio,
          descuentoUnitario: it.descuentoUnitario,
          tasaIva: p.tasaIva as 0 | 5 | 10,
          codigoBarras: it.codigoBarras ?? p.codigoBarras,
        };
      }
      if (!it.descripcion || it.precioUnitario === undefined || it.tasaIva === undefined)
        throw new HttpError(400, `Ítem ${i + 1}: indique productoId o descripcion, precioUnitario y tasaIva`);
      return {
        codigo: it.codigo ?? String(i + 1),
        descripcion: it.descripcion,
        unidadMedida: it.unidadMedida ?? 77,
        cantidad: it.cantidad,
        precioUnitario: it.precioUnitario,
        descuentoUnitario: it.descuentoUnitario,
        tasaIva: it.tasaIva,
        codigoBarras: it.codigoBarras,
      };
    }),
  ).then((items) => {
    // Sin precio no hay operación: SIFEN rechazaría el ítem (o quedaría una factura en cero)
    items.forEach((it, i) => {
      if (!(it.precioUnitario > 0)) throw new HttpError(400, `Ítem ${i + 1} (${it.descripcion}): el precio debe ser mayor a cero`);
    });
    return items;
  });
}

// ---------- Numeración ----------

/**
 * Toma el siguiente número del rango de forma atómica. Con emisiones simultáneas nunca
 * pasa de `rangoHasta` (si se pasa, la transacción se deshace).
 */
export async function tomarNumero(timbradoId: string): Promise<number> {
  return prisma.$transaction(async (tx) => {
    let t = await tx.timbrado.update({ where: { id: timbradoId }, data: { ultimoNumero: { increment: 1 } } });
    // Los números inutilizados ante SIFEN no se vuelven a usar: se saltan
    for (let inu = await inutilizadoEn(tx, t, t.ultimoNumero); inu; inu = await inutilizadoEn(tx, t, t.ultimoNumero))
      t = await tx.timbrado.update({ where: { id: timbradoId }, data: { ultimoNumero: inu.hasta + 1 } });
    if (t.ultimoNumero > t.rangoHasta)
      throw new HttpError(400, `Se agotó el rango del timbrado ${t.numero} (${t.establecimiento}-${t.puntoExpedicion}, hasta ${t.rangoHasta}): cargue un nuevo rango`);
    return t.ultimoNumero;
  });
}

/**
 * Ejecuta la emisión con el número ya tomado. Si falla antes de guardar el documento
 * (firma, CSC, base de datos), devuelve el número para no dejar saltos en la numeración;
 * solo si nadie tomó el siguiente mientras tanto.
 */
export async function conDevolucion<T>(timbradoId: string, numero: number, emitir: () => Promise<T>, anterior = numero - 1): Promise<T> {
  try {
    return await emitir();
  } catch (e) {
    const guardado = await prisma.documento.count({ where: { timbradoId, numero } });
    if (!guardado) await prisma.timbrado.updateMany({ where: { id: timbradoId, ultimoNumero: numero }, data: { ultimoNumero: anterior } });
    // Mismo número guardado a la vez por otra emisión (índice único): conflicto claro
    if (typeof e === 'object' && e && (e as { code?: string }).code === 'P2002')
      throw new HttpError(409, `El número ${numero} ya fue usado en esta caja por otra emisión simultánea`);
    throw e;
  }
}

/**
 * Número indicado por el ERP: debe estar dentro del rango y no estar usado en esa caja.
 * Puede haber saltos (el ERP manda); el contador avanza hasta el mayor número usado,
 * así una emisión sin número nunca repite uno del ERP. Devuelve el contador anterior.
 */
export async function reservarNumero(timbradoId: string, numero: number, etiqueta = 'La factura'): Promise<number> {
  return prisma.$transaction(async (tx) => {
    const t = await tx.timbrado.findUniqueOrThrow({ where: { id: timbradoId } });
    const caja = `${t.establecimiento}-${t.puntoExpedicion}`;
    if (numero < t.rangoDesde || numero > t.rangoHasta)
      throw new HttpError(400, `El número ${numero} está fuera del rango del timbrado ${t.numero} en la caja ${caja} (${t.rangoDesde} a ${t.rangoHasta})`);
    const existe = await tx.documento.findFirst({ where: { timbradoId, numero }, select: { id: true, numeroCompleto: true, estado: true, cdc: true } });
    if (existe)
      throw new HttpError(409, `${etiqueta} ${existe.numeroCompleto} ya existe (id ${existe.id}, estado ${existe.estado}, CDC ${existe.cdc}). Si fue un reintento, consúltela en vez de emitirla de nuevo.`);
    const inu = await inutilizadoEn(tx, t, numero);
    if (inu)
      throw new HttpError(409, `El número ${numero} de la caja ${caja} fue inutilizado ante SIFEN (rango ${inu.desde} a ${inu.hasta}): no se puede usar`);
    if (numero > t.ultimoNumero) await tx.timbrado.update({ where: { id: timbradoId }, data: { ultimoNumero: numero } });
    return t.ultimoNumero;
  });
}

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** Inutilización aprobada (o en trámite) que incluye ese número en la caja y tipo de documento del rango. */
export function inutilizadoEn(tx: Tx | typeof prisma, t: { id: string }, numero: number) {
  return tx.inutilizacion.findFirst({
    where: {
      timbradoId: t.id,
      estado: { in: ['aprobado', 'enviando'] },
      desde: { lte: numero },
      hasta: { gte: numero },
    },
    select: { desde: true, hasta: true },
  });
}

/** Un documento cuyo número fue inutilizado ante SIFEN no se puede enviar ni corregir. */
async function noInutilizado(doc: { timbradoId: string; numero: number; numeroCompleto: string }) {
  const inu = await inutilizadoEn(prisma, { id: doc.timbradoId }, doc.numero);
  if (inu) throw new HttpError(409, `El número ${doc.numeroCompleto} fue inutilizado ante SIFEN (rango ${inu.desde} a ${inu.hasta}): este documento ya no se puede enviar`);
}

/** Id de evento correlativo por empresa (cancelaciones e inutilizaciones): SIFEN no acepta repetirlo. */
export async function siguienteIdEvento(empresaId: string): Promise<number> {
  const [eventos, inutilizaciones] = await Promise.all([
    prisma.evento.count({ where: { documento: { empresaId } } }),
    prisma.inutilizacion.count({ where: { empresaId } }),
  ]);
  return eventos + inutilizaciones + 1;
}

// ---------- Casos de uso ----------

/** Crea, firma y guarda una factura electrónica. Opcionalmente la envía a SIFEN. */
export async function emitirFactura(empresaId: string, input: FacturaInput) {
  const empresa = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } });
  const cert = certificadoDe(empresa);
  if (!empresa.cscCifrado) throw new HttpError(400, 'La empresa no tiene CSC configurado');
  const cscCifrado = empresa.cscCifrado; // validado arriba (se usa dentro de la emisión)
  if (input.moneda !== 'PYG' && !input.tipoCambio) throw new HttpError(400, 'Tipo de cambio requerido para moneda extranjera');

  const timbrado = await prisma.timbrado.findFirst({
    where: {
      empresaId, activo: true, tipoDocumento: 1,
      ...(input.timbradoId ? { id: input.timbradoId } : {}),
      ...(input.establecimiento ? { establecimiento: input.establecimiento } : {}),
      ...(input.puntoExpedicion ? { puntoExpedicion: input.puntoExpedicion } : {}),
    },
    orderBy: { createdAt: 'asc' },
  });
  if (!timbrado)
    throw new HttpError(400, input.establecimiento || input.puntoExpedicion
      ? `No hay un timbrado activo para facturas en la caja ${input.establecimiento ?? '(cualquier establecimiento)'}-${input.puntoExpedicion ?? '(cualquier punto)'}`
      : 'No hay un timbrado activo para facturas electrónicas');
  if (!input.numero && timbrado.ultimoNumero >= timbrado.rangoHasta)
    throw new HttpError(400, `Se agotó el rango del timbrado ${timbrado.numero} (${timbrado.establecimiento}-${timbrado.puntoExpedicion}, hasta ${timbrado.rangoHasta}): cargue un nuevo rango`);

  const receptor = await resolverReceptor(empresaId, input);
  const calculo = calcularDocumento(await resolverItems(empresaId, input), input.moneda);
  // Condición de venta: se valida antes de tomar número (datos incompletos o contradictorios no consumen número)
  const ahora = new Date();
  const credito = resolverCredito(input, ahora);

  // Numeración: la del ERP si la envía; si no, correlativa atómica por timbrado/establecimiento/punto
  const anterior = input.numero ? await reservarNumero(timbrado.id, input.numero) : undefined;
  const numero = input.numero ?? (await tomarNumero(timbrado.id));
  // Si algo falla antes de guardar el documento, el número se devuelve (sin saltos en la numeración)
  return conDevolucion(timbrado.id, numero, async () => {

  const codigoSeguridad = generarCodigoSeguridad();
  const cdc = generarCDC({
    tipoDocumento: 1,
    ruc: empresa.ruc,
    dv: empresa.dv,
    establecimiento: timbrado.establecimiento,
    puntoExpedicion: timbrado.puntoExpedicion,
    numero,
    tipoContribuyente: empresa.tipoContribuyente,
    fechaEmision: ahora,
    codigoSeguridad,
  });

  const datos: DatosFactura = {
    cdc,
    codigoSeguridad,
    fechaEmision: ahora,
    fechaFirma: ahora,
    timbrado,
    numero,
    emisor: empresa,
    receptor,
    tipoTransaccion: input.tipoTransaccion,
    condicion: input.condicion,
    plazoCredito: credito?.plazoCredito,
    pago: input.condicion === 1 ? input.pago : undefined,
    tipoCambio: input.tipoCambio,
    calculo,
    infoAdicional: input.infoAdicional,
  };

  const { xml: firmado, digestValue } = firmarXml(construirXmlFactura(datos), cert);
  const qrUrl = generarUrlQR({
    ambiente: ambienteSeguro(empresa),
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

  const numeroCompleto = `${timbrado.establecimiento}-${timbrado.puntoExpedicion}-${String(numero).padStart(7, '0')}`;
  const doc = await prisma.documento.create({
    data: {
      empresaId,
      timbradoId: timbrado.id,
      numero,
      numeroCompleto,
      cdc,
      codigoSeguridad,
      fechaEmision: ahora,
      notificarMail: input.notificarMail ?? null,
      receptorNombre: receptor.razonSocial,
      receptorDoc: receptor.contribuyente ? `${receptor.ruc}-${receptor.dv}` : receptor.numeroDocumento || '0',
      moneda: input.moneda,
      totalGeneral: calculo.totales.totalGeneral,
      totalIva: calculo.totales.totalIva,
      xmlFirmado: agregarQR(firmado, qrUrl),
      qrUrl,
      datosJson: JSON.stringify({
        emisor: { ...empresa, cscCifrado: undefined, certificadoCifrado: undefined, certPasswordCifrado: undefined, apiKeyHash: undefined },
        receptor,
        calculo,
        timbrado: { numero: timbrado.numero, fechaInicio: timbrado.fechaInicio },
        condicion: input.condicion,
        plazoCredito: credito?.plazoCredito,
        plazoDias: credito?.plazoDias,
        vencimiento: credito?.vencimiento,
        pago: input.condicion === 1 ? input.pago : undefined,
        tipoCambio: input.tipoCambio,
        tipoTransaccion: input.tipoTransaccion,
        infoAdicional: input.infoAdicional,
      }),
    },
  });

  return input.enviar ? enviarDocumento(empresaId, doc.id) : doc;
  }, anterior);
}

export async function documentoDe(empresaId: string, id: string) {
  const doc = await prisma.documento.findFirst({ where: { id, empresaId }, include: { empresa: true } });
  if (!doc) throw new HttpError(404, 'Documento no encontrado');
  return doc;
}

function estadoDesde(estadoSifen?: string): string {
  if (!estadoSifen) return 'error_envio';
  if (estadoSifen === 'Aprobado') return 'aprobado';
  if (estadoSifen.startsWith('Aprobado')) return 'aprobado_obs';
  return 'rechazado';
}

/** Códigos de SIFEN (confirmados en sifen-test). */
const SIFEN_CDC_ENCONTRADO = '0422'; // siConsDE: el DE existe (está aprobado)
const SIFEN_CDC_INEXISTENTE = '0420'; // siConsDE: no existe o fue rechazado
const SIFEN_CDC_DUPLICADO = '1001'; // siRecepDE: ese CDC ya fue recibido y aprobado antes

/** Un envío en curso se considera abandonado (caída del servidor) pasado este tiempo. */
const ENVIO_ABANDONADO_MS = 3 * 60_000;

/** Estados en que no sabemos si SIFEN recibió el documento: pudo llegar aunque no hubo respuesta. */
const ESTADOS_INCIERTOS = ['error_envio', 'enviado'];

type Verificacion =
  | { resultado: 'aprobado'; codigo: string; mensaje?: string; protocolo?: string; xml: string }
  | { resultado: 'no_existe' }
  | { resultado: 'desconocido'; mensaje: string };

/**
 * Pregunta a SIFEN por el CDC. Se usa antes de reenviar o corregir un documento cuyo
 * envío anterior quedó sin respuesta (corte, tiempo agotado): SIFEN pudo haberlo aprobado.
 */
async function verificarEnSifen(ambiente: Ambiente, cdc: string, cert: Certificado): Promise<Verificacion> {
  try {
    const r = await consultarDE(ambiente, cdc, cert);
    if (r.ok) {
      const protocolo = /<(?:\w+:)?dProtAut>(\d+)</.exec(r.xml)?.[1];
      return { resultado: 'aprobado', codigo: r.codigo ?? SIFEN_CDC_ENCONTRADO, mensaje: r.mensaje, protocolo, xml: r.xml };
    }
    if (r.httpStatus === 200 && r.codigo === SIFEN_CDC_INEXISTENTE) return { resultado: 'no_existe' };
    return { resultado: 'desconocido', mensaje: r.mensaje ?? `Respuesta inesperada de SIFEN (${r.codigo ?? `HTTP ${r.httpStatus}`})` };
  } catch (e) {
    return { resultado: 'desconocido', mensaje: e instanceof Error ? e.message : String(e) };
  }
}

/** Datos para marcar un documento como aprobado a partir de la consulta por CDC. */
function aprobadoPorConsulta(v: Extract<Verificacion, { resultado: 'aprobado' }>) {
  return {
    estado: 'aprobado',
    codigoRespuesta: v.codigo,
    mensajeRespuesta: 'Aprobado en SIFEN (verificado por CDC: el envío anterior llegó aunque no hubo respuesta)',
    ...(v.protocolo ? { protocolo: v.protocolo } : {}),
    respuestaXml: v.xml,
  };
}

/**
 * Envía (o reenvía) un documento a SIFEN y guarda la respuesta.
 *
 * Seguridad ante errores de comunicación:
 *  - Marca el documento como "enviado" de forma atómica: dos envíos simultáneos del mismo
 *    documento no se pisan (el segundo recibe 409).
 *  - Si el envío anterior quedó sin respuesta, primero consulta el CDC: si SIFEN ya lo aprobó,
 *    lo marca aprobado sin reenviar. Si no se puede verificar, no reenvía.
 *  - Si SIFEN responde "CDC duplicado" (1001), consulta el CDC y lo marca aprobado.
 *  - Nunca cambia el CDC ni el número: el reenvío es del mismo XML firmado.
 */
export async function enviarDocumento(empresaId: string, id: string) {
  const actual = await documentoDe(empresaId, id);
  // En un lote: "enviar" consulta el resultado del lote (nunca se reenvía mientras SIFEN lo procesa)
  const doc = actual.estado === 'en_lote' ? await resolverLote(actual) : await enviarASifen(empresaId, id);
  return notificarAprobado(empresaId, doc);
}

/** Aprobado: envía el KuDE por correo si corresponde (un error de correo no afecta al documento). */
async function notificarAprobado<T extends Documento>(empresaId: string, doc: T) {
  if (!['aprobado', 'aprobado_obs'].includes(doc.estado)) return doc;
  const { notificarSiCorresponde } = await import('./correo.js');
  return notificarSiCorresponde(empresaId, doc);
}

type DatosTransmision = { tipo: 'sincronico' | 'lote' | 'consulta_lote'; xmlEnviado?: string | null; respuesta?: string | null; estado?: string | null; codigo?: string | null; mensaje?: string | null; loteProtocolo?: string | null };

/** Guarda una transmisión en el historial (conservación de XML). Nunca se borra ni se modifica. */
async function registrarTransmision(doc: { id: string; empresaId: string }, t: DatosTransmision) {
  await prisma.transmisionSifen.create({ data: { empresaId: doc.empresaId, documentoId: doc.id, ...t } });
}
const mensajeError = (e: unknown) => (e instanceof Error ? e.message : String(e));

async function enviarASifen(empresaId: string, id: string) {
  const doc = await documentoDe(empresaId, id);
  if (['aprobado', 'aprobado_obs', 'cancelado'].includes(doc.estado))
    throw new HttpError(409, `El documento ya está ${doc.estado}`);
  await noInutilizado(doc);
  const cert = certificadoDe(doc.empresa);
  const ambiente = ambienteSeguro(doc.empresa); // lanza antes de conectarse si está bloqueada

  // Candado: solo un envío a la vez por documento (un "enviado" viejo se considera abandonado)
  const abandonado = new Date(Date.now() - ENVIO_ABANDONADO_MS);
  const { count } = await prisma.documento.updateMany({
    where: {
      id,
      empresaId,
      OR: [{ estado: { in: ['generado', 'rechazado', 'error_envio'] } }, { estado: 'enviado', enviadoAt: { lt: abandonado } }],
    },
    data: { estado: 'enviado', enviadoAt: new Date() },
  });
  if (!count) throw new HttpError(409, 'El documento ya se está enviando a SIFEN: espere unos segundos y actualice la lista');

  // Solo actualiza si sigue "enviado" (nadie más lo resolvió mientras tanto)
  const terminar = async (data: Record<string, unknown>) => {
    await prisma.documento.updateMany({ where: { id, estado: 'enviado' }, data });
    return prisma.documento.findUniqueOrThrow({ where: { id } });
  };

  if (ESTADOS_INCIERTOS.includes(doc.estado)) {
    const v = await verificarEnSifen(ambiente, doc.cdc, cert);
    if (v.resultado === 'aprobado') return terminar(aprobadoPorConsulta(v));
    if (v.resultado === 'desconocido')
      return terminar({
        estado: 'error_envio',
        mensajeRespuesta: `No se reenvió: no se pudo verificar en SIFEN si el envío anterior llegó (${v.mensaje}). Reintente más tarde.`,
      });
  }

  if (doc.empresa.envioLote) return enviarEnLote(ambiente, doc, cert, terminar);
  let r;
  try {
    r = await enviarDE(ambiente, doc.xmlFirmado, cert);
  } catch (e) {
    await registrarTransmision(doc, { tipo: 'sincronico', xmlEnviado: doc.xmlFirmado, estado: 'error', mensaje: mensajeError(e) });
    return terminar({ estado: 'error_envio', mensajeRespuesta: mensajeError(e) });
  }
  await registrarTransmision(doc, { tipo: 'sincronico', xmlEnviado: doc.xmlFirmado, respuesta: r.xml, estado: r.estado ?? null, codigo: r.codigo ?? null, mensaje: r.mensaje ?? null });
  try {
    if (r.codigo === SIFEN_SOLO_LOTE) {
      // Este RUC solo puede enviar por lote: se recuerda para la empresa y se reenvía por lote ahora
      await prisma.empresa.update({ where: { id: doc.empresaId }, data: { envioLote: true } });
      return await enviarEnLote(ambiente, doc, cert, terminar);
    }
    if (r.codigo === SIFEN_CDC_DUPLICADO) {
      const v = await verificarEnSifen(ambiente, doc.cdc, cert);
      if (v.resultado === 'aprobado') return terminar(aprobadoPorConsulta(v));
      if (v.resultado === 'desconocido')
        return terminar({ estado: 'error_envio', codigoRespuesta: r.codigo, mensajeRespuesta: `SIFEN indicó CDC duplicado y no se pudo confirmar su estado (${v.mensaje}). Reintente más tarde.` });
    }
    return terminar({
      estado: estadoDesde(r.estado),
      codigoRespuesta: r.codigo,
      mensajeRespuesta: r.mensaje,
      protocolo: r.protocolo,
      respuestaXml: r.xml,
    });
  } catch (e) {
    return terminar({ estado: 'error_envio', mensajeRespuesta: mensajeError(e) });
  }
}

const SIFEN_SOLO_LOTE = '1264'; // siRecepDE: "RUC del emisor no está habilitado para utilizar este tipo de servicio"
const LOTE_EN_PROCESO = '0361';
const LOTE_CONCLUIDO = '0362';
/** Esperas tras enviar un lote antes de consultar su resultado (en la misma solicitud). */
export const esperasLote = { ms: [4000, 8000] };
const pausa = (ms: number) => new Promise((ok) => setTimeout(ok, ms));

type Terminar = (data: Record<string, unknown>) => Promise<Awaited<ReturnType<typeof documentoDe>> | Documento>;

/** Envía un documento en un lote de uno (siRecepLoteDE) y espera unos segundos su resultado. */
async function enviarEnLote(ambiente: Ambiente, doc: Awaited<ReturnType<typeof documentoDe>>, cert: Certificado, terminar: Terminar) {
  let r;
  try {
    r = await enviarLoteDE(ambiente, [doc.xmlFirmado], cert);
  } catch (e) {
    await registrarTransmision(doc, { tipo: 'lote', xmlEnviado: doc.xmlFirmado, estado: 'error', mensaje: mensajeError(e) });
    return terminar({ estado: 'error_envio', mensajeRespuesta: mensajeError(e) });
  }
  await registrarTransmision(doc, {
    tipo: 'lote', xmlEnviado: doc.xmlFirmado, respuesta: r.xml, estado: r.ok ? 'Recibido' : 'Rechazado', codigo: r.codigo ?? null, mensaje: r.mensaje ?? null, loteProtocolo: r.protocoloLote ?? null,
  });
  if (!r.ok)
    return terminar({
      estado: r.httpStatus === 200 && r.codigo ? 'rechazado' : 'error_envio',
      codigoRespuesta: r.codigo,
      mensajeRespuesta: `Lote no recibido: ${r.mensaje ?? 'sin respuesta de SIFEN'}`,
      respuestaXml: r.xml,
    });
  await terminar({
    estado: 'en_lote',
    loteProtocolo: r.protocoloLote,
    codigoRespuesta: r.codigo,
    mensajeRespuesta: `Recibido en el lote N° ${r.protocoloLote}: SIFEN lo está procesando`,
    respuestaXml: r.xml,
  });
  let d = await prisma.documento.findUniqueOrThrow({ where: { id: doc.id } });
  for (const ms of esperasLote.ms) {
    await pausa(ms);
    d = await resolverLote(d);
    if (d.estado !== 'en_lote') break;
  }
  return d;
}

/**
 * Consulta el resultado del lote de un documento "en_lote" y lo actualiza.
 * Si sigue en proceso o no hay respuesta, lo deja como está (se vuelve a consultar más tarde).
 */
export async function resolverLote(doc: Documento): Promise<Documento> {
  if (doc.estado !== 'en_lote' || !doc.loteProtocolo) return doc;
  const empresa = await prisma.empresa.findUniqueOrThrow({ where: { id: doc.empresaId } });
  const ambiente = ambienteSeguro(empresa);
  const cert = certificadoDe(empresa);
  const actualizar = async (data: Record<string, unknown>) => {
    await prisma.documento.updateMany({ where: { id: doc.id, estado: 'en_lote' }, data });
    return prisma.documento.findUniqueOrThrow({ where: { id: doc.id } });
  };
  let c;
  try {
    c = await consultarLote(ambiente, doc.loteProtocolo, cert);
  } catch {
    return doc;
  }
  if (c.codigo === LOTE_EN_PROCESO || c.httpStatus !== 200) return doc;
  const res = c.resultados.find((x) => x.cdc === doc.cdc);
  // Solo se guarda la consulta que trae un resultado (las de "en proceso" no aportan nada)
  await registrarTransmision(doc, {
    tipo: 'consulta_lote', respuesta: c.xml, estado: res?.estado ?? null, codigo: res?.codigo ?? c.codigo ?? null, mensaje: res?.mensaje ?? c.mensaje ?? null, loteProtocolo: doc.loteProtocolo,
  });
  if (c.codigo === LOTE_CONCLUIDO && res)
    return actualizar({
      estado: estadoDesde(res.estado),
      codigoRespuesta: res.codigo,
      mensajeRespuesta: res.mensaje,
      protocolo: res.protocolo ?? null,
      respuestaXml: c.xml,
    });
  // Lote no encontrado o consulta extemporánea: se decide por la consulta del CDC
  const v = await verificarEnSifen(ambiente, doc.cdc, cert);
  if (v.resultado === 'aprobado') return actualizar(aprobadoPorConsulta(v));
  if (v.resultado === 'no_existe')
    return actualizar({
      estado: 'rechazado',
      codigoRespuesta: c.codigo,
      mensajeRespuesta: `SIFEN no procesó el lote N° ${doc.loteProtocolo} (${c.mensaje ?? c.codigo}). Puede reenviarlo.`,
    });
  return doc;
}

/** Revisa periódicamente los documentos en lote de todas las empresas (lo llama el servidor). */
export async function revisarLotesPendientes() {
  const pendientes = await prisma.documento.findMany({ where: { estado: 'en_lote' }, orderBy: { enviadoAt: 'asc' }, take: 50 });
  for (const d of pendientes) {
    try {
      const r = await resolverLote(d);
      if (r.estado !== 'en_lote') await notificarAprobado(r.empresaId, r);
    } catch (e) {
      console.error(`Lote del documento ${d.numeroCompleto}:`, e instanceof Error ? e.message : e);
    }
  }
}

export async function consultarDocumento(empresaId: string, id: string) {
  const doc = await documentoDe(empresaId, id);
  const r = await consultarDE(ambienteSeguro(doc.empresa), doc.cdc, certificadoDe(doc.empresa));
  return { codigo: r.codigo, mensaje: r.mensaje, encontrado: r.ok, xml: r.xml };
}

export async function cancelarDocumento(empresaId: string, id: string, motivo: string) {
  const doc = await documentoDe(empresaId, id);
  if (!['aprobado', 'aprobado_obs'].includes(doc.estado))
    throw new HttpError(409, 'Solo se pueden cancelar documentos aprobados por SIFEN');
  const cert = certificadoDe(doc.empresa);
  // Id de evento correlativo por empresa: SIFEN no acepta repetir el mismo Id
  const idEvento = await siguienteIdEvento(empresaId);
  const xml = construirEventoCancelacion(doc.cdc, motivo, cert, idEvento);
  let estado = 'error';
  let mensaje: string | undefined;
  let respuesta: string | undefined;
  try {
    const r = await enviarEvento(ambienteSeguro(doc.empresa), xml, cert);
    estado = r.ok ? 'aprobado' : 'rechazado';
    mensaje = r.mensaje;
    respuesta = r.xml;
  } catch (e) {
    mensaje = e instanceof Error ? e.message : String(e);
  }
  const evento = await prisma.evento.create({
    data: { documentoId: id, tipo: 'cancelacion', motivo, estado, mensaje, xml, respuesta },
  });
  if (estado === 'aprobado') await prisma.documento.update({ where: { id }, data: { estado: 'cancelado' } });
  return evento;
}

/**
 * Corrige un documento rechazado (o con error de envío): vuelve a generar y firmar su XML
 * con el generador actual, conservando número, CDC y fecha de emisión. Opcionalmente cambia
 * el receptor. SIFEN no registra los documentos rechazados, así que el mismo CDC puede reenviarse.
 *
 * Con "error de envío" el envío anterior pudo haber llegado: antes de regenerar se consulta el CDC.
 * Si SIFEN ya lo aprobó no se toca (se marca aprobado); si no se puede verificar, no se corrige.
 * Así nunca queda en el sistema un XML distinto del que SIFEN aprobó.
 */
export async function regenerarDocumento(empresaId: string, id: string, cambios: { receptor?: z.infer<typeof receptorSchema>; fechaFuturaFactura?: string } = {}) {
  const doc = await documentoDe(empresaId, id);
  if (!['rechazado', 'error_envio', 'generado'].includes(doc.estado))
    throw new HttpError(409, 'Solo se pueden corregir documentos rechazados, con error de envío o sin enviar');
  await noInutilizado(doc);
  if (![1, 5, 7].includes(doc.tipoDocumento)) throw new HttpError(400, 'Este tipo de documento no se puede corregir');
  const empresa = doc.empresa;
  const cert = certificadoDe(empresa);
  if (!empresa.cscCifrado) throw new HttpError(400, 'La empresa no tiene CSC configurado');
  const ambiente = ambienteSeguro(empresa);
  const timbrado = await prisma.timbrado.findUniqueOrThrow({ where: { id: doc.timbradoId } });

  if (ESTADOS_INCIERTOS.includes(doc.estado)) {
    const v = await verificarEnSifen(ambiente, doc.cdc, cert);
    if (v.resultado === 'aprobado') {
      await prisma.documento.updateMany({ where: { id: doc.id, estado: doc.estado }, data: aprobadoPorConsulta(v) });
      throw new HttpError(
        409,
        'No se corrigió: SIFEN ya tenía este documento aprobado (el envío anterior llegó aunque no hubo respuesta). Quedó marcado como aprobado. Para cambiar sus datos, emita una nota de crédito o cancélelo.',
      );
    }
    if (v.resultado === 'desconocido')
      throw new HttpError(409, `Todavía no se puede corregir: no se pudo verificar en SIFEN si el envío anterior llegó (${v.mensaje}). Reintente más tarde.`);
  }

  const previo = JSON.parse(doc.datosJson);
  const receptor: Receptor = cambios.receptor
    ? { ...cambios.receptor, dv: cambios.receptor.contribuyente && cambios.receptor.ruc ? (cambios.receptor.dv ?? calcularDV(cambios.receptor.ruc)) : cambios.receptor.dv }
    : previo.receptor;
  const calculo = previo.calculo;
  if (calculo.moneda !== 'PYG' && !previo.tipoCambio)
    throw new HttpError(400, 'El documento no tiene guardado el tipo de cambio: emita una factura nueva');

  const ahora = new Date();
  const datos: DatosFactura = {
    cdc: doc.cdc,
    codigoSeguridad: doc.codigoSeguridad,
    fechaEmision: doc.fechaEmision,
    fechaFirma: ahora,
    timbrado,
    numero: doc.numero,
    emisor: empresa,
    receptor,
    tipoTransaccion: previo.tipoTransaccion ?? 1,
    condicion: previo.condicion ?? 1,
    plazoCredito: previo.plazoCredito,
    pago: previo.pago,
    tipoCambio: previo.tipoCambio,
    calculo,
    infoAdicional: previo.infoAdicional,
    tipoDocumento: doc.tipoDocumento === 5 ? 5 : doc.tipoDocumento === 7 ? 7 : 1,
    notaCredito: previo.notaCredito ? { motivo: previo.notaCredito.motivo, cdcAsociado: previo.notaCredito.cdcAsociado, impreso: previo.notaCredito.impreso } : undefined,
    remision: previo.remision
      ? {
          ...previo.remision,
          fechaFuturaFactura: cambios.fechaFuturaFactura
            ? new Date(`${cambios.fechaFuturaFactura}T12:00:00Z`)
            : previo.remision.fechaFuturaFactura ? new Date(previo.remision.fechaFuturaFactura) : undefined,
          traslado: {
            ...previo.remision.traslado,
            fechaInicio: new Date(previo.remision.traslado.fechaInicio),
            fechaFin: new Date(previo.remision.traslado.fechaFin),
          },
        }
      : undefined,
  };
  const { xml: firmado, digestValue } = firmarXml(construirXmlFactura(datos), cert);
  const qrUrl = generarUrlQR({
    ambiente,
    cdc: doc.cdc,
    fechaEmision: doc.fechaEmision,
    receptorId: receptor.contribuyente ? receptor.ruc! : receptor.numeroDocumento || '0',
    esContribuyente: receptor.contribuyente,
    // La nota de remisión no tiene montos: en el QR van en 0
    totalGeneral: doc.tipoDocumento === 7 ? 0 : calculo.totales.totalGeneral,
    totalIva: doc.tipoDocumento === 7 ? 0 : calculo.totales.totalIva,
    cantidadItems: calculo.items.length,
    digestValue,
    idCsc: empresa.idCsc,
    csc: descifrarTexto(empresa.cscCifrado),
    decimales: calculo.decimales,
  });
  return prisma.documento.update({
    where: { id: doc.id },
    data: {
      xmlFirmado: agregarQR(firmado, qrUrl),
      qrUrl,
      receptorNombre: receptor.razonSocial,
      receptorDoc: receptor.contribuyente ? `${receptor.ruc}-${receptor.dv}` : receptor.numeroDocumento || '0',
      datosJson: JSON.stringify({ ...previo, receptor, ...(datos.remision ? { remision: { ...previo.remision, fechaFuturaFactura: datos.remision.fechaFuturaFactura } } : {}) }),
      estado: 'generado',
      codigoRespuesta: null,
      mensajeRespuesta: null,
      protocolo: null,
      respuestaXml: null,
    },
  });
}
