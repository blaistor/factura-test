import crypto from 'node:crypto';
import { config } from './config.js';

// AES-256-GCM para guardar certificados, contraseñas y CSC cifrados en la base de datos.
const llave = Buffer.from(config.masterKey, 'hex');

export function cifrar(dato: Buffer | string): string {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', llave, iv);
  const enc = Buffer.concat([c.update(typeof dato === 'string' ? Buffer.from(dato, 'utf8') : dato), c.final()]);
  return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}

export function descifrar(texto: string): Buffer {
  const [iv, tag, enc] = texto.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', llave, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(enc), d.final()]);
}

export const descifrarTexto = (t: string) => descifrar(t).toString('utf8');

export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
