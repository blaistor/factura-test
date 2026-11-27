import { Router } from 'express';
import { prisma } from '../db.js';
import { empresaDe, soloRoles } from '../auth.js';
import { ah, HttpError } from '../http.js';
import { inutilizacionPublica, inutilizacionSchema, inutilizar } from '../servicios/inutilizacion.js';

/** Rangos de números inutilizados ante SIFEN. Consulta: todos; inutilizar: administradores y la API del ERP. */
export const inutilizaciones = Router();

inutilizaciones.get('/', ah(async (req, res) => {
  const lista = await prisma.inutilizacion.findMany({
    where: { empresaId: empresaDe(req) },
    include: { timbrado: true },
    orderBy: { createdAt: 'desc' },
    take: 500,
  });
  res.json(lista.map(inutilizacionPublica));
}));

// XML del evento y respuesta de SIFEN
inutilizaciones.get('/:id/xml', ah(async (req, res) => {
  const i = await prisma.inutilizacion.findFirst({ where: { id: req.params.id, empresaId: empresaDe(req) } });
  if (!i) throw new HttpError(404, 'Inutilización no encontrada');
  res.json({ xml: i.xml, respuesta: i.respuesta });
}));

inutilizaciones.post('/', soloRoles('superadmin', 'admin', 'api'), ah(async (req, res) => {
  const i = await inutilizar(empresaDe(req), inutilizacionSchema.parse(req.body), req.ctx.usuarioId);
  res.status(201).json(inutilizacionPublica(i));
}));
