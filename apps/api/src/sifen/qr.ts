import crypto from 'node:crypto';
import { SIFEN_URLS, SIFEN_VERSION, type Ambiente } from './constantes.js';
import { fechaHoraSifen } from './fechas.js';
import { num } from './calculos.js';

export interface DatosQR {
  ambiente: Ambiente;
  cdc: string;
  fechaEmision: Date;
  receptorId: string; // RUC (sin DV) o número de documento del receptor
  esContribuyente: boolean;
  totalGeneral: number;
  totalIva: number;
  cantidadItems: number;
  digestValue: string; // base64, tal como aparece en la firma
  idCsc: string; // ej: "0001"
  csc: string; // Código de Seguridad del Contribuyente
  decimales: number;
}

const hex = (s: string) => Buffer.from(s, 'utf8').toString('hex');

/** Genera la URL del QR (dCarQR) con el hash cHashQR = SHA-256(parámetros + CSC). */
export function generarUrlQR(d: DatosQR): string {
  const params =
    `nVersion=${SIFEN_VERSION}` +
    `&Id=${d.cdc}` +
    `&dFeEmiDE=${hex(fechaHoraSifen(d.fechaEmision))}` +
    (d.esContribuyente ? `&dRucRec=${d.receptorId}` : `&dNumIDRec=${d.receptorId}`) +
    `&dTotGralOpe=${num(d.totalGeneral, d.decimales)}` +
    `&dTotIVA=${num(d.totalIva, d.decimales)}` +
    `&cItems=${d.cantidadItems}` +
    `&DigestValue=${hex(d.digestValue)}` +
    `&IdCSC=${d.idCsc}`;
  const hash = crypto.createHash('sha256').update(params + d.csc).digest('hex');
  return `${SIFEN_URLS[d.ambiente].qr}${params}&cHashQR=${hash}`;
}
