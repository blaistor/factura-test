import { Router } from 'express';
import { empresaDe, soloRoles } from '../auth.js';
import { ah } from '../http.js';
import { exportacionSchema, exportarXml } from '../servicios/exportacion.js';

/** Exportación de XML para conservación (ZIP por período). Solo administradores. */
export const exportar = Router();

exportar.get('/xml', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const r = await exportarXml(empresaDe(req), exportacionSchema.parse(req.query));
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${r.nombre}"`);
  res.setHeader('X-Documentos', String(r.documentos));
  res.setHeader('X-Inutilizaciones', String(r.inutilizaciones));
  res.send(r.zip);
}));
