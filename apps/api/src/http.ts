import type { NextFunction, Request, Response, RequestHandler } from 'express';
import { ZodError } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string, public detalle?: unknown) {
    super(message);
  }
}

/** Envuelve handlers async para que los errores lleguen al middleware de errores. */
export const ah =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    fn(req, res, next).catch(next);
  };

export function manejadorErrores(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof ZodError) {
    return res.status(400).json({ error: 'Datos inválidos', detalle: err.flatten() });
  }
  if (err instanceof HttpError) {
    return res.status(err.status).json({ error: err.message, detalle: err.detalle });
  }
  // Errores del lector de JSON de express (body-parser): son errores del cliente, no del servidor
  if (err && typeof err === 'object' && 'type' in err) {
    if (err.type === 'entity.parse.failed')
      return res.status(400).json({ error: 'JSON inválido: revise la sintaxis del cuerpo (comillas dobles, comas, llaves)', detalle: err instanceof Error ? err.message : undefined });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'El cuerpo de la solicitud supera el máximo permitido (5 MB)' });
  }
  if (err && typeof err === 'object' && 'code' in err && err.code === 'P2002') {
    return res.status(409).json({ error: 'Ya existe un registro con esos datos' });
  }
  console.error(err);
  res.status(500).json({ error: err instanceof Error ? err.message : 'Error interno' });
}
