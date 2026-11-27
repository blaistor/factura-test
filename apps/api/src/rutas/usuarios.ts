import { Router, type Request } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../db.js';
import { soloRoles, ROLES_USUARIO } from '../auth.js';
import { ah, HttpError } from '../http.js';

/**
 * Reglas:
 *  - superadmin: crea/edita cualquier usuario; asigna administradores a una o más empresas.
 *  - admin: solo ve y gestiona usuarios de rol "usuario" dentro de sus empresas asignadas.
 *  - usuario: no accede a esta sección.
 * Asignaciones: superadmin = ninguna, admin = 1 o más, usuario = exactamente 1.
 */
export const usuarios = Router();
usuarios.use(soloRoles('superadmin', 'admin'));

const baseSchema = z.object({
  nombre: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().min(3, 'Usuario muy corto').max(120).regex(/^\S+$/, 'Sin espacios'),
  rol: z.enum(ROLES_USUARIO),
  empresas: z.array(z.string()).default([]),
  activo: z.boolean().default(true),
});
const crearSchema = baseSchema.extend({ password: z.string().min(4, 'Mínimo 4 caracteres').max(200) });
const editarSchema = baseSchema.extend({ password: z.string().min(4, 'Mínimo 4 caracteres').max(200).optional().or(z.literal('')) });

const include = {
  asignaciones: { include: { empresa: { select: { id: true, razonSocial: true, ruc: true, dv: true } } } },
} as const;

type UsuarioConAsignaciones = Awaited<ReturnType<typeof cargar>>;
const cargar = (id: string) => prisma.usuario.findUnique({ where: { id }, include });

function publico(u: NonNullable<UsuarioConAsignaciones>, req: Request) {
  const visibles = u.asignaciones
    .map((a) => a.empresa)
    .filter((e) => req.ctx.rol === 'superadmin' || req.ctx.empresasPermitidas.includes(e.id));
  return { id: u.id, nombre: u.nombre, email: u.email, rol: u.rol, activo: u.activo, createdAt: u.createdAt, empresas: visibles };
}

/** Valida rol/empresas según quién hace la acción. */
async function validar(req: Request, data: z.infer<typeof baseSchema>) {
  const empresas = [...new Set(data.empresas)];
  if (req.ctx.rol === 'admin') {
    if (data.rol !== 'usuario') throw new HttpError(403, 'Un administrador solo puede gestionar usuarios de empresa');
    if (empresas.some((id) => !req.ctx.empresasPermitidas.includes(id))) throw new HttpError(403, 'No tiene acceso a esa empresa');
  }
  if (data.rol === 'superadmin' && empresas.length) throw new HttpError(400, 'El superusuario no se asigna a empresas: ve todas');
  if (data.rol === 'admin' && empresas.length < 1) throw new HttpError(400, 'Asigne al menos una empresa al administrador');
  if (data.rol === 'usuario' && empresas.length !== 1) throw new HttpError(400, 'El usuario de empresa debe tener exactamente una empresa');
  if (empresas.length) {
    const n = await prisma.empresa.count({ where: { id: { in: empresas } } });
    if (n !== empresas.length) throw new HttpError(400, 'Alguna empresa no existe');
  }
  return empresas;
}

/** Un admin solo puede tocar usuarios de rol "usuario" de sus empresas. */
function puedeGestionar(req: Request, u: NonNullable<UsuarioConAsignaciones>) {
  if (req.ctx.rol === 'superadmin') return true;
  return u.rol === 'usuario' && u.asignaciones.every((a) => req.ctx.empresasPermitidas.includes(a.empresaId));
}

async function esUltimoSuperadmin(id: string) {
  const otros = await prisma.usuario.count({ where: { rol: 'superadmin', activo: true, id: { not: id } } });
  return otros === 0;
}

usuarios.get('/', ah(async (req, res) => {
  const where =
    req.ctx.rol === 'superadmin'
      ? {}
      : { rol: 'usuario', asignaciones: { some: { empresaId: { in: req.ctx.empresasPermitidas } } } };
  const lista = await prisma.usuario.findMany({ where, include, orderBy: [{ rol: 'asc' }, { nombre: 'asc' }] });
  res.json(lista.map((u) => publico(u, req)));
}));

usuarios.post('/', ah(async (req, res) => {
  const data = crearSchema.parse(req.body);
  const empresas = await validar(req, data);
  const u = await prisma.usuario.create({
    data: {
      nombre: data.nombre,
      email: data.email,
      rol: data.rol,
      activo: data.activo,
      passwordHash: await bcrypt.hash(data.password, 10),
      asignaciones: { create: empresas.map((empresaId) => ({ empresaId })) },
    },
    include,
  });
  res.status(201).json(publico(u, req));
}));

usuarios.put('/:id', ah(async (req, res) => {
  const actual = await cargar(req.params.id);
  if (!actual || !puedeGestionar(req, actual)) throw new HttpError(404, 'Usuario no encontrado');
  const data = editarSchema.parse(req.body);
  const empresas = await validar(req, data);

  const pierdeSuper = actual.rol === 'superadmin' && (data.rol !== 'superadmin' || !data.activo);
  if (pierdeSuper && (await esUltimoSuperadmin(actual.id))) throw new HttpError(409, 'Debe quedar al menos un superusuario activo');
  if (actual.id === req.ctx.usuarioId && !data.activo) throw new HttpError(409, 'No puede desactivarse a sí mismo');

  const u = await prisma.$transaction(async (tx) => {
    await tx.usuarioEmpresa.deleteMany({ where: { usuarioId: actual.id } });
    return tx.usuario.update({
      where: { id: actual.id },
      data: {
        nombre: data.nombre,
        email: data.email,
        rol: data.rol,
        activo: data.activo,
        ...(data.password ? { passwordHash: await bcrypt.hash(data.password, 10) } : {}),
        asignaciones: { create: empresas.map((empresaId) => ({ empresaId })) },
      },
      include,
    });
  });
  res.json(publico(u, req));
}));

usuarios.delete('/:id', ah(async (req, res) => {
  const actual = await cargar(req.params.id);
  if (!actual || !puedeGestionar(req, actual)) throw new HttpError(404, 'Usuario no encontrado');
  if (actual.id === req.ctx.usuarioId) throw new HttpError(409, 'No puede eliminarse a sí mismo');
  if (actual.rol === 'superadmin' && (await esUltimoSuperadmin(actual.id))) throw new HttpError(409, 'Debe quedar al menos un superusuario activo');
  await prisma.usuario.delete({ where: { id: actual.id } });
  res.status(204).end();
}));
