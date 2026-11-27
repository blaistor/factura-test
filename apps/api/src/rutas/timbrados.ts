import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { empresaDe, soloRoles } from '../auth.js';
import { ah, HttpError } from '../http.js';
import { TIPOS_DOCUMENTO } from '../sifen/constantes.js';

/**
 * Timbrados habilitados de la empresa.
 * Un timbrado (número + inicio de vigencia) tiene uno o más rangos:
 * establecimiento / punto de expedición / tipo de documento / numeración desde–hasta.
 * Cada rango es una fila de la tabla Timbrado (lleva su propia numeración correlativa).
 */
export const timbrados = Router();
const gestion = soloRoles('superadmin', 'admin');

const numeroTimbrado = z.string().regex(/^\d{8}$/, 'El número de timbrado tiene 8 dígitos');
const cabecera = z.object({ numero: numeroTimbrado, fechaInicio: z.coerce.date() });
const rangoBase = z.object({
  tipoDocumento: z.coerce.number().int().refine((v) => v in TIPOS_DOCUMENTO, 'Tipo de documento inválido'),
  establecimiento: z.string().regex(/^\d{3}$/, 'Establecimiento: 3 dígitos, ej: 001'),
  puntoExpedicion: z.string().regex(/^\d{3}$/, 'Punto de expedición: 3 dígitos, ej: 001'),
  rangoDesde: z.coerce.number().int().min(1).max(9999999),
  rangoHasta: z.coerce.number().int().min(1).max(9999999),
  ultimoNumero: z.coerce.number().int().min(0).optional(),
  activo: z.boolean().default(true),
});
const rango = rangoBase.refine((r) => r.rangoDesde <= r.rangoHasta, { message: 'El rango "desde" no puede ser mayor que "hasta"', path: ['rangoHasta'] });

function validarUltimo(r: { rangoDesde: number; rangoHasta: number; ultimoNumero?: number }) {
  if (r.ultimoNumero === undefined) return r.rangoDesde - 1;
  if (r.ultimoNumero < r.rangoDesde - 1 || r.ultimoNumero > r.rangoHasta)
    throw new HttpError(400, `El último número usado debe estar entre ${r.rangoDesde - 1} y ${r.rangoHasta}`);
  return r.ultimoNumero;
}

async function grupo(empresaId: string, numero: string) {
  const filas = await prisma.timbrado.findMany({ where: { empresaId, numero } });
  if (!filas.length) throw new HttpError(404, 'Timbrado no encontrado');
  return filas;
}

// Lista plana de rangos (la usa Nueva factura para elegir punto de expedición)
timbrados.get('/', ah(async (req, res) => {
  res.json(await prisma.timbrado.findMany({ where: { empresaId: empresaDe(req) }, orderBy: [{ numero: 'asc' }, { establecimiento: 'asc' }, { puntoExpedicion: 'asc' }] }));
}));

// Timbrados agrupados con sus rangos
timbrados.get('/habilitados', ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const filas = await prisma.timbrado.findMany({
    where: { empresaId },
    orderBy: [{ establecimiento: 'asc' }, { puntoExpedicion: 'asc' }, { tipoDocumento: 'asc' }],
    include: { _count: { select: { documentos: true } } },
  });
  const grupos = new Map<string, { numero: string; fechaInicio: Date; activo: boolean; documentos: number; rangos: unknown[] }>();
  for (const { _count, ...f } of filas) {
    const g = grupos.get(f.numero) ?? { numero: f.numero, fechaInicio: f.fechaInicio, activo: false, documentos: 0, rangos: [] };
    g.activo ||= f.activo;
    g.documentos += _count.documentos;
    g.rangos.push({ ...f, documentos: _count.documentos });
    grupos.set(f.numero, g);
  }
  res.json([...grupos.values()].sort((a, b) => b.fechaInicio.getTime() - a.fechaInicio.getTime()));
}));

// Alta de timbrado con su primer rango
timbrados.post('/habilitados', gestion, ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const body = cabecera.extend({ rango }).parse(req.body);
  if (await prisma.timbrado.count({ where: { empresaId, numero: body.numero } }))
    throw new HttpError(409, 'Ese timbrado ya está cargado: agregue un rango en él');
  const r = body.rango;
  res.status(201).json(await prisma.timbrado.create({
    data: { empresaId, numero: body.numero, fechaInicio: body.fechaInicio, ...r, ultimoNumero: validarUltimo(r) },
  }));
}));

// Edición de la cabecera (número / inicio de vigencia) para todos sus rangos
timbrados.put('/habilitados/:numero', gestion, ah(async (req, res) => {
  const empresaId = empresaDe(req);
  await grupo(empresaId, req.params.numero);
  const body = cabecera.parse(req.body);
  if (body.numero !== req.params.numero && (await prisma.timbrado.count({ where: { empresaId, numero: body.numero } })))
    throw new HttpError(409, 'Ya existe otro timbrado con ese número');
  await prisma.timbrado.updateMany({ where: { empresaId, numero: req.params.numero }, data: body });
  res.json({ ok: true });
}));

// Activar / desactivar todo el timbrado
timbrados.patch('/habilitados/:numero/activo', gestion, ah(async (req, res) => {
  const empresaId = empresaDe(req);
  await grupo(empresaId, req.params.numero);
  const { activo } = z.object({ activo: z.boolean() }).parse(req.body);
  await prisma.timbrado.updateMany({ where: { empresaId, numero: req.params.numero }, data: { activo } });
  res.json({ ok: true });
}));

timbrados.delete('/habilitados/:numero', gestion, ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const filas = await grupo(empresaId, req.params.numero);
  if (await prisma.documento.count({ where: { timbradoId: { in: filas.map((f) => f.id) } } }))
    throw new HttpError(409, 'El timbrado ya tiene documentos emitidos: desactívelo en lugar de eliminarlo');
  await prisma.timbrado.deleteMany({ where: { empresaId, numero: req.params.numero } });
  res.status(204).end();
}));

// Rangos
timbrados.post('/habilitados/:numero/rangos', gestion, ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const [g] = await grupo(empresaId, req.params.numero);
  const r = rango.parse(req.body);
  res.status(201).json(await prisma.timbrado.create({
    data: { empresaId, numero: g.numero, fechaInicio: g.fechaInicio, ...r, ultimoNumero: validarUltimo(r) },
  }));
}));

timbrados.put('/rangos/:id', gestion, ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const actual = await prisma.timbrado.findFirst({ where: { id: req.params.id, empresaId }, include: { _count: { select: { documentos: true } } } });
  if (!actual) throw new HttpError(404, 'Rango no encontrado');
  const r = rango.parse(req.body);
  const cambiaClave =
    r.tipoDocumento !== actual.tipoDocumento || r.establecimiento !== actual.establecimiento || r.puntoExpedicion !== actual.puntoExpedicion;
  if (actual._count.documentos && cambiaClave)
    throw new HttpError(409, 'Este rango ya tiene documentos: no se puede cambiar el tipo, establecimiento ni punto de expedición');
  const ultimoNumero = validarUltimo({ ...r, ultimoNumero: r.ultimoNumero ?? actual.ultimoNumero });
  res.json(await prisma.timbrado.update({ where: { id: actual.id }, data: { ...r, ultimoNumero } }));
}));

timbrados.delete('/rangos/:id', gestion, ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const actual = await prisma.timbrado.findFirst({ where: { id: req.params.id, empresaId }, include: { _count: { select: { documentos: true } } } });
  if (!actual) throw new HttpError(404, 'Rango no encontrado');
  if (actual._count.documentos) throw new HttpError(409, 'Este rango ya tiene documentos emitidos: desactívelo en lugar de eliminarlo');
  if ((await prisma.timbrado.count({ where: { empresaId, numero: actual.numero } })) === 1)
    throw new HttpError(409, 'Es el único rango del timbrado: elimine el timbrado completo');
  await prisma.timbrado.delete({ where: { id: actual.id } });
  res.status(204).end();
}));
