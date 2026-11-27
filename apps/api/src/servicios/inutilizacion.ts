import { z } from 'zod';
import { prisma } from '../db.js';
import { HttpError } from '../http.js';
import { construirEventoInutilizacion } from '../sifen/eventos.js';
import { enviarEvento } from '../sifen/soap.js';
import { ambienteSeguro, certificadoDe, siguienteIdEvento } from './emision.js';

/**
 * Inutilización de números ante SIFEN (evento rGeVeInu).
 * Se informa un rango de números de una caja (timbrado, establecimiento, punto) y tipo de documento
 * que no se va a usar: saltos de la numeración del ERP o números de documentos rechazados.
 * Una vez aprobada, esos números no se pueden volver a usar.
 */
export const inutilizacionSchema = z
  .object({
    /** Rango del timbrado (fila de Timbrados). Alternativa: tipoDocumento + caja. */
    timbradoId: z.string().optional(),
    tipoDocumento: z.coerce.number().int().refine((v) => [1, 4, 5, 6, 7].includes(v), 'tipoDocumento: 1 factura, 4 autofactura, 5 nota de crédito, 6 nota de débito, 7 remisión').optional(),
    establecimiento: z.string().regex(/^\d{3}$/, 'Establecimiento: 3 dígitos, ej: 001').optional(),
    puntoExpedicion: z.string().regex(/^\d{3}$/, 'Punto de expedición: 3 dígitos, ej: 001').optional(),
    desde: z.coerce.number().int().min(1).max(9999999),
    hasta: z.coerce.number().int().min(1).max(9999999),
    motivo: z.string().trim().min(5, 'El motivo debe tener al menos 5 caracteres').max(500),
  })
  .refine((v) => v.desde <= v.hasta, { message: '"desde" no puede ser mayor que "hasta"', path: ['hasta'] })
  .refine((v) => v.timbradoId || (v.tipoDocumento && v.establecimiento && v.puntoExpedicion), {
    message: 'Indique timbradoId, o tipoDocumento, establecimiento y puntoExpedicion',
    path: ['timbradoId'],
  });
export type InutilizacionInput = z.infer<typeof inutilizacionSchema>;

/** Estados de documento cuyo número NO se puede inutilizar (fue o puede ser aprobado por SIFEN). */
const ESTADOS_EN_USO = ['generado', 'enviado', 'en_lote', 'error_envio', 'aprobado', 'aprobado_obs', 'cancelado'];

export async function inutilizar(empresaId: string, input: InutilizacionInput, usuario?: string) {
  const empresa = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } });
  const cert = certificadoDe(empresa);
  const ambiente = ambienteSeguro(empresa); // corta antes de tocar nada si la instalación no admite ese ambiente

  const t = await prisma.timbrado.findFirst({
    where: input.timbradoId
      ? { id: input.timbradoId, empresaId }
      : { empresaId, tipoDocumento: input.tipoDocumento, establecimiento: input.establecimiento, puntoExpedicion: input.puntoExpedicion },
    orderBy: [{ activo: 'desc' }, { createdAt: 'asc' }],
  });
  if (!t) throw new HttpError(404, 'No hay un timbrado con esa caja y tipo de documento');
  const caja = `${t.establecimiento}-${t.puntoExpedicion}`;
  if (input.desde < t.rangoDesde || input.hasta > t.rangoHasta)
    throw new HttpError(400, `El rango ${input.desde} a ${input.hasta} está fuera del habilitado en la caja ${caja} (${t.rangoDesde} a ${t.rangoHasta})`);

  // Reserva el rango (estado "enviando") en una transacción: bloquea esos números para nuevas emisiones
  const idEvento = await siguienteIdEvento(empresaId);
  const xml = construirEventoInutilizacion(
    { timbrado: t.numero, establecimiento: t.establecimiento, puntoExpedicion: t.puntoExpedicion, tipoDocumento: t.tipoDocumento, desde: input.desde, hasta: input.hasta },
    input.motivo,
    cert,
    idEvento,
  );
  const registro = await prisma.$transaction(async (tx) => {
    const usados = await tx.documento.findMany({
      where: { timbradoId: t.id, numero: { gte: input.desde, lte: input.hasta }, estado: { in: ESTADOS_EN_USO } },
      select: { numeroCompleto: true, estado: true },
      orderBy: { numero: 'asc' },
      take: 5,
    });
    if (usados.length)
      throw new HttpError(409, `No se puede inutilizar: el rango incluye documentos que no están rechazados (${usados.map((u) => `${u.numeroCompleto} ${u.estado}`).join(', ')}). Solo se inutilizan números sin usar o de documentos rechazados.`);
    const solapa = await tx.inutilizacion.findFirst({
      where: { timbradoId: t.id, estado: { in: ['aprobado', 'enviando'] }, desde: { lte: input.hasta }, hasta: { gte: input.desde } },
    });
    if (solapa) throw new HttpError(409, `El rango se superpone con otra inutilización ${solapa.estado === 'aprobado' ? 'aprobada' : 'en curso'} (${solapa.desde} a ${solapa.hasta})`);
    return tx.inutilizacion.create({
      data: { empresaId, timbradoId: t.id, desde: input.desde, hasta: input.hasta, motivo: input.motivo, estado: 'enviando', idEvento, xml, usuario },
    });
  });

  let data: { estado: string; codigo?: string; mensaje?: string; respuesta?: string };
  try {
    const r = await enviarEvento(ambiente, xml, cert);
    data = { estado: r.ok ? 'aprobado' : 'rechazado', codigo: r.codigo, mensaje: r.mensaje, respuesta: r.xml };
  } catch (e) {
    data = { estado: 'error', mensaje: `Sin respuesta de SIFEN: ${e instanceof Error ? e.message : String(e)}. Revise y vuelva a intentar.` };
  }
  return prisma.inutilizacion.update({ where: { id: registro.id }, data, include: { timbrado: true } });
}

/** Datos para la lista (sin el XML). */
export function inutilizacionPublica(i: { xml?: string; respuesta?: string | null; timbrado: { numero: string; establecimiento: string; puntoExpedicion: string; tipoDocumento: number } } & Record<string, unknown>) {
  const { xml, respuesta, timbrado, ...resto } = i;
  void xml; void respuesta;
  return {
    ...resto,
    timbrado: timbrado.numero,
    establecimiento: timbrado.establecimiento,
    puntoExpedicion: timbrado.puntoExpedicion,
    tipoDocumento: timbrado.tipoDocumento,
  };
}
