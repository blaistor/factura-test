import { Router, type Request } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { empresaDe } from '../auth.js';
import { ah, HttpError } from '../http.js';
import {
  cancelarDocumento,
  consultarDocumento,
  documentoDe,
  emitirFactura,
  enviarDocumento,
  facturaSchema,
  receptorSchema,
  regenerarDocumento,
} from '../servicios/emision.js';
import { generarKude } from '../servicios/kude.js';
import { acreditadoDe, emitirNotaCredito, notaCreditoSchema } from '../servicios/notaCredito.js';
import { emitirRemision, remisionSchema } from '../servicios/remision.js';
import { disenoPara } from './plantillas.js';
import { enviarCorreoDocumento } from '../servicios/correo.js';

export const documentos = Router();

/**
 * Archivos que el ERP puede pedir en la misma respuesta, con ?incluir=xml,kude,respuesta
 * (o "incluir": ["xml", "kude"] en el cuerpo). Sin pedirlos, la respuesta solo trae los enlaces.
 */
const INCLUIBLES = ['xml', 'kude', 'respuesta'] as const;
type Incluible = (typeof INCLUIBLES)[number];

/** Lee y valida "incluir" ANTES de emitir: un valor inválido no debe dejar un documento emitido con respuesta de error. */
function pedidos(req: Request): Set<Incluible> {
  const crudo = req.query.incluir ?? (req.body && typeof req.body === 'object' ? (req.body as { incluir?: unknown }).incluir : undefined);
  if (crudo === undefined || crudo === '') return new Set();
  const lista = (Array.isArray(crudo) ? crudo : [crudo]).flatMap((v) => String(v).split(',')).map((v) => v.trim().toLowerCase()).filter(Boolean);
  const malos = lista.filter((v) => !(INCLUIBLES as readonly string[]).includes(v));
  if (malos.length) throw new HttpError(400, `incluir: valor no válido (${malos.join(', ')}). Use ${INCLUIBLES.join(', ')}`);
  return new Set(lista as Incluible[]);
}

/** Respuesta con enlaces siempre y, si se pidieron, el XML firmado, el KuDE (PDF en base64) y la respuesta de SIFEN. */
async function conArchivos<T extends object>(req: Request, inc: Set<Incluible>, empresaId: string, id: string, base: T) {
  const enlaces = { xml: `/api/documentos/${id}/xml`, kude: `/api/documentos/${id}/kude` };
  if (!inc.size) return { ...base, enlaces };
  const doc = await documentoDe(empresaId, id);
  const extra: Record<string, unknown> = {};
  if (inc.has('xml')) extra.xml = doc.xmlFirmado;
  if (inc.has('respuesta')) extra.respuestaSifen = doc.respuestaXml ?? null;
  if (inc.has('kude')) {
    const plantillaId = typeof req.query.plantilla === 'string' && req.query.plantilla ? req.query.plantilla : undefined;
    const pdf = await generarKude(doc, await disenoPara(empresaId, doc.tipoDocumento, plantillaId));
    extra.kude = { nombre: `${doc.cdc}.pdf`, tipo: 'application/pdf', base64: pdf.toString('base64') };
  }
  return { ...base, enlaces, ...extra };
}

const campos = Object.fromEntries(
  ['id', 'tipoDocumento', 'documentoOrigenId', 'numero', 'numeroCompleto', 'cdc', 'fechaEmision', 'receptorNombre', 'receptorDoc', 'moneda',
    'totalGeneral', 'totalIva', 'estado', 'codigoRespuesta', 'mensajeRespuesta', 'protocolo', 'qrUrl', 'enviadoAt', 'createdAt',
    'notificarMail', 'correoEstado', 'correoPara', 'correoMensaje', 'correoEnviadoAt']
    .map((k) => [k, true]),
);

// En PostgreSQL la búsqueda de texto ignora mayúsculas/minúsculas (en SQLite ya es así para ASCII
// y Prisma no admite `mode` con ese motor)
const SIN_MAYUSCULAS = (process.env.DATABASE_URL ?? '').startsWith('postgres') ? ({ mode: 'insensitive' } as const) : {};
const pad = (s: string, n: number) => s.padStart(n, '0');

/**
 * Condiciones de búsqueda libre: nombre o documento del cliente, CDC y número de comprobante.
 * El número admite partes y sin ceros: "002-0000003", "002-3", "1-2-3" o solo "3".
 */
function condicionesBusqueda(q: string) {
  const o: object[] = [
    { receptorNombre: { contains: q, ...SIN_MAYUSCULAS } },
    { receptorDoc: { contains: q, ...SIN_MAYUSCULAS } },
    { numeroCompleto: { contains: q } },
    { cdc: { contains: q.replace(/\s/g, '') } },
  ];
  const partes = q.trim().split('-');
  if (partes.length <= 3 && partes.every((p) => /^\d+$/.test(p))) {
    const numero = Number(partes[partes.length - 1]);
    if (numero > 0 && numero <= 9_999_999) {
      const [est, pto] = partes.length === 3 ? partes : partes.length === 2 ? [undefined, partes[0]] : [];
      o.push({
        numero,
        ...(est ? { numeroCompleto: { startsWith: `${pad(est, 3)}-${pad(pto!, 3)}-` } } : pto ? { numeroCompleto: { contains: `-${pad(pto, 3)}-` } } : {}),
      });
    }
  }
  return o;
}

documentos.get('/', ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const { estado, q, desde, hasta, tipo, establecimiento, punto } = req.query as Record<string, string | undefined>;
  const est = establecimiento && /^\d{1,3}$/.test(establecimiento) ? pad(establecimiento, 3) : undefined;
  const pto = punto && /^\d{1,3}$/.test(punto) ? pad(punto, 3) : undefined;
  const lista = await prisma.documento.findMany({
    where: {
      empresaId,
      ...(estado ? { estado } : {}),
      ...(tipo && /^\d+$/.test(tipo) ? { tipoDocumento: Number(tipo) } : {}),
      // Número con formato EEE-PPP-NNNNNNN
      ...(est || pto
        ? { numeroCompleto: est ? { startsWith: `${est}-${pto ? `${pto}-` : ''}` } : { contains: `-${pto}-` } }
        : {}),
      ...(q?.trim() ? { OR: condicionesBusqueda(q.trim()) } : {}),
      ...(desde || hasta
        ? { fechaEmision: { ...(desde ? { gte: new Date(desde) } : {}), ...(hasta ? { lte: new Date(hasta + 'T23:59:59') } : {}) } }
        : {}),
    },
    select: campos,
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  // Número de la factura de origen (notas de crédito y remisiones), aunque no esté en el resultado
  const filas = lista as unknown as ({ documentoOrigenId: string | null } & Record<string, unknown>)[];
  const idsOrigen = [...new Set(filas.map((d) => d.documentoOrigenId).filter((x): x is string => !!x))];
  const origenes = new Map<string, string>(
    idsOrigen.length
      ? (await prisma.documento.findMany({ where: { id: { in: idsOrigen }, empresaId }, select: { id: true, numeroCompleto: true } })).map((o) => [o.id, o.numeroCompleto])
      : [],
  );
  res.json(filas.map((d) => ({ ...d, origenNumero: d.documentoOrigenId ? origenes.get(d.documentoOrigenId) ?? null : null })));
}));

documentos.post('/', ah(async (req, res) => {
  const inc = pedidos(req);
  const doc = await emitirFactura(empresaDe(req), facturaSchema.parse(req.body));
  const { xmlFirmado, respuestaXml, datosJson, ...resto } = doc;
  void xmlFirmado; void respuestaXml; void datosJson;
  res.status(201).json(await conArchivos(req, inc, empresaDe(req), doc.id, resto));
}));

// Nota de crédito sobre una factura aprobada
documentos.post('/notas-credito', ah(async (req, res) => {
  const inc = pedidos(req);
  const doc = await emitirNotaCredito(empresaDe(req), notaCreditoSchema.parse(req.body));
  const { xmlFirmado, respuestaXml, datosJson, ...resto } = doc as typeof doc & { datosJson?: string };
  void xmlFirmado; void respuestaXml; void datosJson;
  res.status(201).json(await conArchivos(req, inc, empresaDe(req), doc.id, resto));
}));

// Nota de remisión (traslado de mercadería), suelta o asociada a una factura aprobada
documentos.post('/remisiones', ah(async (req, res) => {
  const inc = pedidos(req);
  const doc = await emitirRemision(empresaDe(req), remisionSchema.parse(req.body));
  const { xmlFirmado, respuestaXml, datosJson, ...resto } = doc as typeof doc & { datosJson?: string };
  void xmlFirmado; void respuestaXml; void datosJson;
  res.status(201).json(await conArchivos(req, inc, empresaDe(req), doc.id, resto));
}));

// Lo que se puede acreditar de una factura: ítems facturados y saldo sin notas de crédito
documentos.get('/:id/acreditable', ah(async (req, res) => {
  const doc = await documentoDe(empresaDe(req), req.params.id);
  if (doc.tipoDocumento !== 1) throw new HttpError(400, 'Solo las facturas admiten notas de crédito');
  const datos = JSON.parse(doc.datosJson);
  const acreditado = await acreditadoDe(doc.id);
  const notas = await prisma.documento.findMany({
    where: { documentoOrigenId: doc.id, tipoDocumento: 5 },
    select: { id: true, numeroCompleto: true, estado: true, totalGeneral: true, fechaEmision: true },
    orderBy: { createdAt: 'asc' },
  });
  res.json({
    id: doc.id, numeroCompleto: doc.numeroCompleto, cdc: doc.cdc, estado: doc.estado, moneda: doc.moneda,
    receptorNombre: doc.receptorNombre, totalGeneral: doc.totalGeneral, acreditado,
    disponible: Math.round((doc.totalGeneral - acreditado) * 100) / 100,
    items: datos.calculo.items, notas,
  });
}));

documentos.get('/:id', ah(async (req, res) => {
  const inc = pedidos(req);
  const doc = await documentoDe(empresaDe(req), req.params.id);
  const eventos = await prisma.evento.findMany({ where: { documentoId: doc.id }, omit: { xml: true, respuesta: true } });
  const { empresa, xmlFirmado, respuestaXml, ...resto } = doc;
  void empresa; void xmlFirmado; void respuestaXml;
  res.json(await conArchivos(req, inc, doc.empresaId, doc.id, { ...resto, datos: JSON.parse(doc.datosJson), datosJson: undefined, eventos }));
}));

documentos.get('/:id/xml', ah(async (req, res) => {
  const doc = await documentoDe(empresaDe(req), req.params.id);
  res.type('application/xml').attachment(`${doc.cdc}.xml`).send(doc.xmlFirmado);
}));

documentos.get('/:id/kude', ah(async (req, res) => {
  const doc = await documentoDe(empresaDe(req), req.params.id);
  // ?plantilla=<id> elige una plantilla; si no, la plantilla por defecto del tipo de documento
  const plantillaId = typeof req.query.plantilla === 'string' && req.query.plantilla ? req.query.plantilla : undefined;
  const diseno = await disenoPara(doc.empresaId, doc.tipoDocumento, plantillaId);
  res.type('application/pdf').setHeader('Content-Disposition', `inline; filename="${doc.cdc}.pdf"`);
  res.send(await generarKude(doc, diseno));
}));

documentos.post('/:id/enviar', ah(async (req, res) => {
  const inc = pedidos(req);
  const doc = await enviarDocumento(empresaDe(req), req.params.id);
  res.json(await conArchivos(req, inc, empresaDe(req), doc.id, { id: doc.id, numeroCompleto: doc.numeroCompleto, cdc: doc.cdc, estado: doc.estado, codigoRespuesta: doc.codigoRespuesta, mensajeRespuesta: doc.mensajeRespuesta }));
}));

// Corregir un documento rechazado: regenera y firma el XML (opcional: otro receptor) y puede reenviarlo
documentos.post('/:id/regenerar', ah(async (req, res) => {
  const { receptor, enviar, fechaFuturaFactura } = z
    .object({
      receptor: receptorSchema.optional(),
      enviar: z.boolean().default(false),
      // Solo remisión por ventas sin factura: fecha prevista de emisión de la factura
      fechaFuturaFactura: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha AAAA-MM-DD').optional(),
    })
    .parse(req.body ?? {});
  const inc = pedidos(req);
  const empresaId = empresaDe(req);
  await regenerarDocumento(empresaId, req.params.id, { receptor, fechaFuturaFactura });
  const doc = enviar ? await enviarDocumento(empresaId, req.params.id) : await documentoDe(empresaId, req.params.id);
  res.json(await conArchivos(req, inc, empresaId, doc.id, { id: doc.id, numeroCompleto: doc.numeroCompleto, cdc: doc.cdc, estado: doc.estado, codigoRespuesta: doc.codigoRespuesta, mensajeRespuesta: doc.mensajeRespuesta }));
}));

// Enviar (o reenviar) el KuDE y el XML por correo. Sin "para": al correo del cliente
documentos.post('/:id/correo', ah(async (req, res) => {
  const { para } = z
    .object({ para: z.union([z.string(), z.array(z.string())]).optional() })
    .parse(req.body ?? {});
  const lista = para === undefined ? undefined : (Array.isArray(para) ? para : para.split(/[,;\s]+/));
  const d = await enviarCorreoDocumento(empresaDe(req), req.params.id, lista);
  res.json({ id: d.id, correoEstado: d.correoEstado, correoPara: d.correoPara, correoMensaje: d.correoMensaje, correoEnviadoAt: d.correoEnviadoAt });
}));

documentos.post('/:id/consultar', ah(async (req, res) => {
  res.json(await consultarDocumento(empresaDe(req), req.params.id));
}));

documentos.post('/:id/cancelar', ah(async (req, res) => {
  const { motivo } = z.object({ motivo: z.string().min(5).max(500) }).parse(req.body);
  res.json(await cancelarDocumento(empresaDe(req), req.params.id, motivo));
}));

// ---------- Resumen para el inicio ----------
export const dashboard = Router();

dashboard.get('/', ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const [porEstado, porTipo, recientes] = await Promise.all([
    prisma.documento.groupBy({ by: ['estado'], where: { empresaId }, _count: true }),
    prisma.documento.groupBy({
      by: ['tipoDocumento', 'moneda'],
      where: { empresaId, fechaEmision: { gte: inicioMesPy() }, estado: { in: ['aprobado', 'aprobado_obs', 'generado', 'enviado'] } },
      _sum: { totalGeneral: true, totalIva: true },
      _count: true,
    }),
    prisma.documento.findMany({ where: { empresaId }, select: campos, orderBy: { createdAt: 'desc' }, take: 8 }),
  ]);
  res.json({
    porEstado: Object.fromEntries(porEstado.map((p) => [p.estado, p._count])),
    // Guaraníes y dólares por separado (no se mezclan monedas)
    mes: resumenVentas(porTipo.filter((t) => t.moneda === 'PYG')),
    mesUsd: resumenVentas(porTipo.filter((t) => t.moneda === 'USD')),
    recientes,
  });
}));

/** Inicio del mes en curso en hora de Paraguay (UTC-3 todo el año), aunque el servidor esté en UTC. */
export function inicioMesPy(ahora = new Date()): Date {
  const py = new Date(ahora.getTime() - 3 * 3600_000);
  return new Date(Date.UTC(py.getUTCFullYear(), py.getUTCMonth(), 1, 3));
}

/**
 * Ventas netas del mes: facturas y notas de débito suman, notas de crédito restan.
 * Autofacturas (compras) y notas de remisión (sin valor) no cuentan. `cantidad` = facturas emitidas.
 */
export function resumenVentas(porTipo: { tipoDocumento: number; _count: number; _sum: { totalGeneral: number | null; totalIva: number | null } }[]) {
  const signo: Record<number, number> = { 1: 1, 6: 1, 5: -1 };
  let total = 0;
  let iva = 0;
  let cantidad = 0;
  for (const t of porTipo) {
    const s = signo[t.tipoDocumento] ?? 0;
    total += s * (t._sum.totalGeneral ?? 0);
    iva += s * (t._sum.totalIva ?? 0);
    if (t.tipoDocumento === 1) cantidad += t._count;
  }
  return { cantidad, total, iva };
}
