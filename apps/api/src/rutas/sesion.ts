import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../db.js';
import { autenticar, firmarToken } from '../auth.js';
import { ah, HttpError } from '../http.js';

export const sesion = Router();

/** Datos del usuario para el panel, con sus empresas asignadas (activas). */
export async function perfil(usuarioId: string) {
  const u = await prisma.usuario.findUniqueOrThrow({
    where: { id: usuarioId },
    include: { asignaciones: { where: { empresa: { activa: true } }, include: { empresa: { select: { id: true, razonSocial: true, ruc: true, dv: true } } } } },
  });
  return {
    id: u.id,
    nombre: u.nombre,
    email: u.email,
    rol: u.rol,
    empresas: u.asignaciones.map((a) => a.empresa),
  };
}

sesion.post('/login', ah(async (req, res) => {
  // "email" acepta un correo o un nombre de usuario simple (ej: admin)
  const { email, password } = z.object({ email: z.string().trim().min(1).max(255), password: z.string().min(1) }).parse(req.body);
  const u = await prisma.usuario.findUnique({ where: { email: email.toLowerCase() } });
  if (!u || !(await bcrypt.compare(password, u.passwordHash))) throw new HttpError(401, 'Usuario o contraseña incorrectos');
  if (!u.activo) throw new HttpError(403, 'El usuario está desactivado');
  const p = await perfil(u.id);
  if (u.rol !== 'superadmin' && !p.empresas.length) throw new HttpError(403, 'El usuario no tiene empresas activas asignadas');
  res.json({ token: firmarToken(u.id), usuario: p });
}));

sesion.get('/me', autenticar, ah(async (req, res) => {
  if (!req.ctx.usuarioId) throw new HttpError(400, 'Solo para usuarios del panel');
  res.json(await perfil(req.ctx.usuarioId));
}));

/** Cambio de la contraseña propia. */
sesion.post('/password', autenticar, ah(async (req, res) => {
  if (!req.ctx.usuarioId) throw new HttpError(400, 'Solo para usuarios del panel');
  const { actual, nueva } = z.object({ actual: z.string().min(1), nueva: z.string().min(4, 'Mínimo 4 caracteres').max(200) }).parse(req.body);
  const u = await prisma.usuario.findUniqueOrThrow({ where: { id: req.ctx.usuarioId } });
  if (!(await bcrypt.compare(actual, u.passwordHash))) throw new HttpError(400, 'La contraseña actual no es correcta');
  await prisma.usuario.update({ where: { id: u.id }, data: { passwordHash: await bcrypt.hash(nueva, 10) } });
  res.json({ ok: true });
}));
