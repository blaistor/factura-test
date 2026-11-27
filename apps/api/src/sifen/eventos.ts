import { SIFEN_NS, SIFEN_VERSION } from './constantes.js';
import { fechaHoraSifen } from './fechas.js';
import type { Certificado } from './certificado.js';
import { firmarXml } from './firma.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Evento de cancelación (rGeVeCan). Solo para DE aprobados y dentro del plazo
 * que establece la DNIT. El motivo debe tener entre 5 y 500 caracteres.
 */
export function construirEventoCancelacion(cdc: string, motivo: string, cert: Certificado, idEvento = 1): string {
  // SIFEN responde 0100 "Error Inesperado" a eventos con acentos o ñ en el motivo: se envía sin tildes
  motivo = motivoSifen(motivo);
  if (motivo.length < 5 || motivo.length > 500) throw new Error('El motivo debe tener entre 5 y 500 caracteres');
  // Formato del ejemplo del Manual Técnico: Id numérico corto (único por emisor) y schemaLocation también en rGesEve
  if (!Number.isInteger(idEvento) || idEvento < 1 || idEvento > 9_999_999_999) throw new Error('Id de evento inválido');
  const esquema = `${SIFEN_NS} siRecepEvento_v150.xsd`;
  const rEve =
    `<rEve Id="${idEvento}"><dFecFirma>${fechaHoraSifen(new Date())}</dFecFirma><dVerFor>${SIFEN_VERSION}</dVerFor>` +
    `<gGroupTiEvt><rGeVeCan><Id>${cdc}</Id><mOtEve>${esc(motivo)}</mOtEve></rGeVeCan></gGroupTiEvt></rEve>`;
  const xml =
    `<gGroupGesEve xmlns="${SIFEN_NS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${esquema}">` +
    `<rGesEve xsi:schemaLocation="${esquema}">${rEve}</rGesEve></gGroupGesEve>`;
  return firmarXml(xml, cert, 'rEve').xml;
}

export interface RangoInutilizar {
  timbrado: string; // 8 dígitos
  establecimiento: string;
  puntoExpedicion: string;
  tipoDocumento: number; // iTiDE: 1 FE, 4 AFE, 5 NC, 6 ND, 7 NR
  desde: number;
  hasta: number;
}

/**
 * Evento de inutilización (rGeVeInu): números de un timbrado/caja/tipo que no se usarán.
 * Sirve para huecos de numeración y para números de documentos rechazados.
 */
export function construirEventoInutilizacion(r: RangoInutilizar, motivo: string, cert: Certificado, idEvento: number): string {
  motivo = motivoSifen(motivo);
  if (motivo.length < 5 || motivo.length > 500) throw new Error('El motivo debe tener entre 5 y 500 caracteres');
  if (!Number.isInteger(idEvento) || idEvento < 1 || idEvento > 9_999_999_999) throw new Error('Id de evento inválido');
  if (!/^\d{8}$/.test(r.timbrado) || !/^\d{3}$/.test(r.establecimiento) || !/^\d{3}$/.test(r.puntoExpedicion)) throw new Error('Timbrado o caja inválidos');
  if (!(r.desde >= 1 && r.hasta >= r.desde && r.hasta <= 9_999_999)) throw new Error('Rango inválido');
  const n7 = (n: number) => String(n).padStart(7, '0');
  const esquema = `${SIFEN_NS} siRecepEvento_v150.xsd`;
  const rEve =
    `<rEve Id="${idEvento}"><dFecFirma>${fechaHoraSifen(new Date())}</dFecFirma><dVerFor>${SIFEN_VERSION}</dVerFor>` +
    `<gGroupTiEvt><rGeVeInu><dNumTim>${r.timbrado}</dNumTim><dEst>${r.establecimiento}</dEst><dPunExp>${r.puntoExpedicion}</dPunExp>` +
    `<dNumIn>${n7(r.desde)}</dNumIn><dNumFin>${n7(r.hasta)}</dNumFin><iTiDE>${r.tipoDocumento}</iTiDE><mOtEve>${esc(motivo)}</mOtEve></rGeVeInu></gGroupTiEvt></rEve>`;
  const xml =
    `<gGroupGesEve xmlns="${SIFEN_NS}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${esquema}">` +
    `<rGesEve xsi:schemaLocation="${esquema}">${rEve}</rGesEve></gGroupGesEve>`;
  return firmarXml(xml, cert, 'rEve').xml;
}

/** Motivo apto para eventos: sin tildes ni ñ, sin caracteres de control y sin espacios de más. */
export function motivoSifen(motivo: string): string {
  return motivo
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\x20-\x7e]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
