const gs = new Intl.NumberFormat('es-PY', { maximumFractionDigits: 0 });
const usd = new Intl.NumberFormat('es-PY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fechaHora = new Intl.DateTimeFormat('es-PY', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Asuncion' });
const fecha = new Intl.DateTimeFormat('es-PY', { dateStyle: 'medium', timeZone: 'UTC' });

export const moneda = (n: number, m = 'PYG') => (m === 'PYG' ? `Gs. ${gs.format(n)}` : `US$ ${usd.format(n)}`);
export const numero = (n: number) => gs.format(n);
export const fechaHoraPy = (s: string) => fechaHora.format(new Date(s));
export const soloFecha = (s: string) => fecha.format(new Date(s));
/** Nombre corto del tipo de documento electrónico (iTiDE). */
export const TIPO_DOCUMENTO: Record<number, string> = { 1: 'Factura', 4: 'Autofactura', 5: 'Nota de crédito', 6: 'Nota de débito', 7: 'Nota de remisión' };
export const cdcCorto = (cdc: string) => `${cdc.slice(0, 6)}…${cdc.slice(-6)}`;
