import crypto from 'node:crypto';
import { calcularDV } from './dv.js';
import { fechaCdc } from './fechas.js';

export interface DatosCDC {
  tipoDocumento: number; // 1 = FE
  ruc: string; // sin DV
  dv: number;
  establecimiento: string; // 3 dígitos
  puntoExpedicion: string; // 3 dígitos
  numero: number; // hasta 7 dígitos
  tipoContribuyente: number; // 1 física, 2 jurídica
  fechaEmision: Date;
  tipoEmision?: number; // 1 = normal, 2 = contingencia
  codigoSeguridad: string; // 9 dígitos
}

const pad = (v: string | number, n: number) => String(v).padStart(n, '0');

/** Genera el código de seguridad aleatorio de 9 dígitos (no puede ser todo ceros). */
export function generarCodigoSeguridad(): string {
  let cod = '';
  while (!cod || /^0+$/.test(cod)) {
    cod = pad(crypto.randomInt(1, 999_999_999), 9);
  }
  return cod;
}

/**
 * CDC de 44 dígitos:
 * tipoDoc(2) RUC(8) DV(1) est(3) punExp(3) numDoc(7) tipoContrib(1) fecha(8) tipoEmision(1) codSeg(9) DV(1)
 */
export function generarCDC(d: DatosCDC): string {
  if (d.numero < 1 || d.numero > 9_999_999) throw new Error('Número de documento fuera de rango');
  const base =
    pad(d.tipoDocumento, 2) +
    pad(d.ruc, 8) +
    String(d.dv) +
    pad(d.establecimiento, 3) +
    pad(d.puntoExpedicion, 3) +
    pad(d.numero, 7) +
    String(d.tipoContribuyente) +
    fechaCdc(d.fechaEmision) +
    String(d.tipoEmision ?? 1) +
    pad(d.codigoSeguridad, 9);
  if (base.length !== 43) throw new Error(`Base de CDC inválida (${base.length} dígitos)`);
  return base + String(calcularDV(base));
}

export function validarCDC(cdc: string): boolean {
  return /^\d{44}$/.test(cdc) && calcularDV(cdc.slice(0, 43)) === Number(cdc[43]);
}

/** Formato de lectura para el KuDE: grupos de 4 dígitos. */
export function cdcLegible(cdc: string): string {
  return cdc.replace(/(\d{4})(?=\d)/g, '$1 ');
}
