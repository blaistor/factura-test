import { z } from 'zod';
import { prisma } from '../db.js';
import { HttpError } from '../http.js';
import { zipArchivos, type ArchivoZip } from '../sifen/soap.js';

/**
 * Exportación de XML para conservación: un ZIP por empresa y período con
 *  - el XML vigente de cada documento y su última respuesta de SIFEN,
 *  - el historial de transmisiones (incluidos los rechazados) con sus respuestas,
 *  - los eventos de cancelación y las inutilizaciones con sus respuestas,
 *  - un índice.csv con una línea por archivo.
 * Período: documentos por fecha de emisión (con todas sus transmisiones y eventos);
 * inutilizaciones por fecha de envío. Fechas en hora de Paraguay.
 */

const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Fecha inválida (AAAA-MM-DD)');
export const exportacionSchema = z
  .object({ desde: fecha, hasta: fecha })
  .refine((p) => p.desde <= p.hasta, { message: '"desde" no puede ser posterior a "hasta"' });

const MAX_DIAS = 366;
const TIPOS: Record<number, string> = { 1: 'Factura', 4: 'Autofactura', 5: 'NotaCredito', 6: 'NotaDebito', 7: 'NotaRemision' };

/** Inicio del día en Paraguay (UTC-3, sin horario de verano desde 2024). */
const inicioDiaPy = (d: string) => new Date(`${d}T00:00:00-03:00`);
/** "2026-11-24T14:05:09" en hora de Paraguay, apto para nombres de archivo. */
function sello(f: Date): string {
  const py = new Date(f.getTime() - 3 * 3600_000).toISOString();
  return py.slice(0, 19).replace(/:/g, '');
}
/** "2026-11-24 14:05:09" en hora de Paraguay, para el índice. */
const fechaPy = (f: Date) => sello(f).replace('T', ' ').replace(/(\d{2})(\d{2})(\d{2})$/, '$1:$2:$3');
const limpio = (s: string) => s.replace(/[^\w.-]+/g, '_');
const csv = (v: unknown) => {
  const t = v === null || v === undefined ? '' : String(v);
  return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

export async function exportarXml(empresaId: string, p: z.infer<typeof exportacionSchema>) {
  const desde = inicioDiaPy(p.desde);
  const hasta = new Date(inicioDiaPy(p.hasta).getTime() + 86_400_000); // exclusivo
  if ((hasta.getTime() - desde.getTime()) / 86_400_000 > MAX_DIAS)
    throw new HttpError(400, `El período no puede superar ${MAX_DIAS} días: exporte por partes`);
  const empresa = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId }, select: { ruc: true, dv: true } });

  const [documentos, inutilizaciones] = await Promise.all([
    prisma.documento.findMany({
      where: { empresaId, fechaEmision: { gte: desde, lt: hasta } },
      include: { transmisiones: { orderBy: { createdAt: 'asc' } }, eventos: { orderBy: { createdAt: 'asc' } } },
      orderBy: [{ tipoDocumento: 'asc' }, { numeroCompleto: 'asc' }],
    }),
    prisma.inutilizacion.findMany({ where: { empresaId, createdAt: { gte: desde, lt: hasta } }, include: { timbrado: true }, orderBy: { createdAt: 'asc' } }),
  ]);

  const archivos: ArchivoZip[] = [];
  const indice: unknown[][] = [['archivo', 'tipo', 'documento', 'cdc', 'fecha (hora de Paraguay)', 'estado', 'codigo', 'mensaje']];
  const agregar = (nombre: string, contenido: string | null | undefined, fila: unknown[], f: Date) => {
    if (!contenido) return;
    archivos.push({ nombre, contenido, fecha: f });
    indice.push([nombre, ...fila]);
  };

  for (const d of documentos) {
    const base = `${TIPOS[d.tipoDocumento] ?? `Tipo${d.tipoDocumento}`}_${d.numeroCompleto}_${d.cdc}`;
    agregar(`documentos/${base}.xml`, d.xmlFirmado, ['documento (XML vigente)', d.numeroCompleto, d.cdc, fechaPy(d.fechaEmision), d.estado, d.codigoRespuesta, d.mensajeRespuesta], d.fechaEmision);
    agregar(`documentos/${base}_respuesta.xml`, d.respuestaXml, ['última respuesta de SIFEN', d.numeroCompleto, d.cdc, fechaPy(d.enviadoAt ?? d.createdAt), d.estado, d.codigoRespuesta, d.mensajeRespuesta], d.enviadoAt ?? d.createdAt);
    d.transmisiones.forEach((t, i) => {
      const n = `transmisiones/${base}/${String(i + 1).padStart(3, '0')}_${sello(t.createdAt)}_${t.tipo}${t.codigo ? `_${limpio(t.codigo)}` : ''}`;
      const fila = [t.tipo, d.numeroCompleto, d.cdc, fechaPy(t.createdAt), t.estado, t.codigo, t.mensaje];
      agregar(`${n}_enviado.xml`, t.xmlEnviado, ['transmisión: XML enviado', ...fila.slice(1)], t.createdAt);
      agregar(`${n}_respuesta.xml`, t.respuesta, [`transmisión (${t.tipo}): respuesta`, ...fila.slice(1)], t.createdAt);
      // Transmisión sin respuesta (corte de conexión): queda en el índice con el error
      if (!t.respuesta) indice.push([`${n}_respuesta.xml (sin respuesta)`, ...fila]);
    });
    for (const e of d.eventos) {
      const n = `eventos/${e.tipo}_${d.numeroCompleto}_${d.cdc}_${sello(e.createdAt)}`;
      const fila = [d.numeroCompleto, d.cdc, fechaPy(e.createdAt), e.estado, null, e.mensaje];
      agregar(`${n}.xml`, e.xml, [`evento ${e.tipo}`, ...fila], e.createdAt);
      agregar(`${n}_respuesta.xml`, e.respuesta, [`evento ${e.tipo}: respuesta`, ...fila], e.createdAt);
    }
  }
  for (const i of inutilizaciones) {
    const rango = `${i.timbrado.establecimiento}-${i.timbrado.puntoExpedicion}_${String(i.desde).padStart(7, '0')}-${String(i.hasta).padStart(7, '0')}`;
    const n = `inutilizaciones/Inutilizacion_${TIPOS[i.timbrado.tipoDocumento] ?? i.timbrado.tipoDocumento}_${rango}_${sello(i.createdAt)}`;
    const fila = [rango, null, fechaPy(i.createdAt), i.estado, i.codigo, i.mensaje];
    agregar(`${n}.xml`, i.xml, ['inutilización', ...fila], i.createdAt);
    agregar(`${n}_respuesta.xml`, i.respuesta, ['inutilización: respuesta', ...fila], i.createdAt);
  }

  // BOM para que Excel lo abra con acentos; separador ";" (configuración regional de Paraguay)
  archivos.push({ nombre: 'indice.csv', contenido: '﻿' + indice.map((f) => f.map(csv).join(';')).join('\r\n') + '\r\n' });
  return {
    nombre: `XML_${empresa.ruc}-${empresa.dv}_${p.desde}_a_${p.hasta}.zip`,
    zip: zipArchivos(archivos),
    documentos: documentos.length,
    inutilizaciones: inutilizaciones.length,
  };
}
