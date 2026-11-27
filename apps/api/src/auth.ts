import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from './config.js';
import { prisma } from './db.js';
import { sha256 } from './cifrado.js';
import { HttpError, ah } from './http.js';

/**
 * superadmin = superusuario del intermediario (todas las empresas)
 * admin      = administrador de una o más empresas asignadas
 * usuario    = usuario de exactamente una empresa
 * api        = integración por API key (una empresa)
 */
export type Rol = 'superadmin' | 'admin' | 'usuario' | 'api';
export const ROLES_USUARIO = ['superadmin', 'admin', 'usuario'] as const;

export interface Contexto {
  usuarioId?: string;
  rol: Rol;
  /** Empresa con la que se opera en esta solicitud */
  empresaId: string | null;
  /** Empresas a las que tiene acceso (vacío para superadmin = todas) */
  empresasPermitidas: string[];
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      ctx: Contexto;
    }
  }
}

export function firmarToken(usuarioId: string) {
  return jwt.sign({ sub: usuarioId }, config.jwtSecret, { expiresIn: '12h' });
}

/**
 * Autentica por:
 *  - Authorization: Bearer <jwt>  (panel web). Rol y empresas se leen de la base en cada solicitud.
 *  - X-API-Key: <clave>           (integraciones de las empresas clientes)
 * La empresa de trabajo se elige con X-Empresa-Id y debe estar entre las permitidas.
 */
export const autenticar = ah(async (req: Request, _res: Response, next: NextFunction) => {
  const apiKey = req.header('x-api-key');
  if (apiKey) {
    const empresa = await prisma.empresa.findUnique({ where: { apiKeyHash: sha256(apiKey) } });
    if (!empresa || !empresa.activa) throw new HttpError(401, 'API key inválida');
    req.ctx = { rol: 'api', empresaId: empresa.id, empresasPermitidas: [empresa.id] };
    return next();
  }

  const h = req.header('authorization');
  if (!h?.startsWith('Bearer ')) throw new HttpError(401, 'No autenticado');
  let sub: string;
  try {
    sub = (jwt.verify(h.slice(7), config.jwtSecret) as { sub: string }).sub;
  } catch {
    throw new HttpError(401, 'Sesión expirada');
  }
  const u = await prisma.usuario.findUnique({
    where: { id: sub },
    include: { asignaciones: { where: { empresa: { activa: true } }, select: { empresaId: true } } },
  });
  if (!u || !u.activo) throw new HttpError(401, 'Usuario desactivado');

  const rol = u.rol as Rol;
  const permitidas = u.asignaciones.map((a) => a.empresaId);
  const pedida = req.header('x-empresa-id') || null;
  let empresaId: string | null;
  if (rol === 'superadmin') {
    empresaId = pedida;
  } else if (pedida && permitidas.includes(pedida)) {
    empresaId = pedida;
  } else if (pedida) {
    throw new HttpError(403, 'No tiene acceso a esa empresa');
  } else {
    empresaId = permitidas[0] ?? null;
  }
  req.ctx = { usuarioId: u.id, rol, empresaId, empresasPermitidas: rol === 'superadmin' ? [] : permitidas };
  next();
});

export function empresaDe(req: Request): string {
  if (!req.ctx.empresaId) throw new HttpError(400, 'Seleccione una empresa');
  return req.ctx.empresaId;
}

/** ¿Puede el usuario actual operar sobre esta empresa? */
export function puedeEmpresa(req: Request, empresaId: string): boolean {
  return req.ctx.rol === 'superadmin' || req.ctx.empresasPermitidas.includes(empresaId);
}

export const soloRoles =
  (...roles: Rol[]) =>
  (req: Request, _res: Response, next: NextFunction) => {
    if (!roles.includes(req.ctx.rol)) return next(new HttpError(403, 'No tiene permisos para esta acción'));
    next();
  };
