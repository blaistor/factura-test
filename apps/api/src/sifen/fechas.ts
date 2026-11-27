// Formatos de fecha en hora de Paraguay (America/Asuncion).
const TZ = 'America/Asuncion';

function partes(fecha: Date): Record<string, string> {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  const out: Record<string, string> = {};
  for (const p of fmt.formatToParts(fecha)) out[p.type] = p.value;
  return out;
}

/** AAAA-MM-DDThh:mm:ss */
export function fechaHoraSifen(fecha: Date): string {
  const p = partes(fecha);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`;
}

/** AAAA-MM-DD */
export function fechaSifen(fecha: Date): string {
  const p = partes(fecha);
  return `${p.year}-${p.month}-${p.day}`;
}

/** AAAAMMDD (para el CDC) */
export function fechaCdc(fecha: Date): string {
  return fechaSifen(fecha).replace(/-/g, '');
}
