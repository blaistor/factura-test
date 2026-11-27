import https from 'node:https';
import { deflateRawSync } from 'node:zlib';
import { SIFEN_NS, SIFEN_PATHS, SIFEN_URLS, type Ambiente } from './constantes.js';
import type { Certificado } from './certificado.js';
import { sinDeclaracion } from './xml.js';

/**
 * Cliente de los web services SOAP 1.2 de SIFEN con autenticación TLS mutua
 * (el certificado digital del contribuyente actúa como certificado de cliente).
 */

export interface RespuestaSifen {
  ok: boolean;
  estado?: string; // dEstRes: "Aprobado", "Aprobado con observación", "Rechazado"
  codigo?: string; // dCodRes
  mensaje?: string; // dMsgRes
  protocolo?: string; // dProtAut
  xml: string;
  httpStatus: number;
}

let contador = 0;
/** dId: identificador de la solicitud (hasta 15 dígitos). */
function nuevoId(): string {
  contador = (contador + 1) % 1000;
  return `${Date.now()}`.slice(-12) + String(contador).padStart(3, '0');
}

function sobre(cuerpo: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="http://www.w3.org/2003/05/soap-envelope"><env:Header/><env:Body>${cuerpo}</env:Body></env:Envelope>`;
}

/** Decodifica entidades XML (SIFEN envía los acentos como &#243;). */
export function decodificarEntidades(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function tag(xml: string, nombre: string): string | undefined {
  const m = new RegExp(`<(?:\\w+:)?${nombre}>([\\s\\S]*?)</(?:\\w+:)?${nombre}>`).exec(xml);
  return m?.[1] !== undefined ? decodificarEntidades(m[1].trim()) : undefined;
}

function post(ambiente: Ambiente, path: string, cuerpo: string, cert: Certificado): Promise<{ status: number; body: string; location?: string }> {
  const url = new URL(path, SIFEN_URLS[ambiente].base);
  const data = Buffer.from(sobre(cuerpo), 'utf8');
  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        method: 'POST',
        hostname: url.hostname,
        path: url.pathname,
        key: cert.privateKeyPem,
        cert: cert.certPem,
        headers: {
          'Content-Type': 'application/soap+xml; charset=utf-8',
          'Content-Length': data.length,
        },
        timeout: 60_000,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'), location: res.headers.location }));
      },
    );
    req.on('timeout', () => req.destroy(new Error('Tiempo de espera agotado al conectar con SIFEN')));
    req.on('error', reject);
    req.end(data);
  });
}

/** Traduce respuestas HTTP que no son SOAP a un mensaje entendible. */
function mensajeHttp(status: number, location?: string): string {
  if (status >= 300 && status < 400 && location?.includes('/vdesk/')) {
    return 'SIFEN rechazó la conexión: el certificado digital no es válido para SIFEN (autofirmado, vencido o de un prestador no habilitado). El documento no fue procesado.';
  }
  if (status === 401 || status === 403) return `SIFEN denegó el acceso (HTTP ${status}): revise el certificado digital.`;
  if (status >= 500) return `SIFEN no está disponible en este momento (HTTP ${status}). Reintente más tarde.`;
  return `Respuesta inesperada de SIFEN (HTTP ${status}${location ? ` → ${location}` : ''})`;
}

function interpretar(status: number, body: string, location?: string): RespuestaSifen {
  const estado = tag(body, 'dEstRes');
  return {
    ok: status === 200 && !!estado && estado.startsWith('Aprobado'),
    estado,
    codigo: tag(body, 'dCodRes'),
    mensaje: tag(body, 'dMsgRes') ?? (status !== 200 ? mensajeHttp(status, location) : undefined),
    protocolo: tag(body, 'dProtAut'),
    xml: body,
    httpStatus: status,
  };
}

/** Envío sincrónico de un DE (siRecepDE). */
export async function enviarDE(ambiente: Ambiente, xmlFirmado: string, cert: Certificado): Promise<RespuestaSifen> {
  const cuerpo = `<rEnviDe xmlns="${SIFEN_NS}"><dId>${nuevoId()}</dId><xDE>${sinDeclaracion(xmlFirmado)}</xDE></rEnviDe>`;
  const r = await post(ambiente, SIFEN_PATHS.recibe, cuerpo, cert);
  return interpretar(r.status, r.body, r.location);
}

/** Consulta de un DE por CDC (siConsDE). */
export async function consultarDE(ambiente: Ambiente, cdc: string, cert: Certificado): Promise<RespuestaSifen> {
  const cuerpo = `<rEnviConsDeRequest xmlns="${SIFEN_NS}"><dId>${nuevoId()}</dId><dCDC>${cdc}</dCDC></rEnviConsDeRequest>`;
  const r = await post(ambiente, SIFEN_PATHS.consulta, cuerpo, cert);
  const res = interpretar(r.status, r.body, r.location);
  // La consulta devuelve el DE dentro de xContenDE cuando existe
  res.ok = r.status === 200 && (res.codigo === '0422' || /xContenDE/.test(r.body));
  return res;
}

/** Envío de un evento firmado (siRecepEvento). `gGroupGesEve` es el XML del grupo de eventos ya firmado. */
export async function enviarEvento(ambiente: Ambiente, gGroupGesEve: string, cert: Certificado): Promise<RespuestaSifen> {
  const cuerpo = `<rEnviEventoDe xmlns="${SIFEN_NS}"><dId>${nuevoId()}</dId><dEvReg>${sinDeclaracion(gGroupGesEve)}</dEvReg></rEnviEventoDe>`;
  const r = await post(ambiente, SIFEN_PATHS.evento, cuerpo, cert);
  const res = interpretar(r.status, r.body, r.location);
  return res;
}

export interface DatosRuc {
  encontrado: boolean;
  codigo?: string;
  mensaje?: string;
  ruc?: string;
  razonSocial?: string;
  estado?: string;
  facturadorElectronico?: boolean;
}

/** Consulta de un RUC en la base de SIFEN (siConsRUC). */
export async function consultarRUC(ambiente: Ambiente, ruc: string, cert: Certificado): Promise<DatosRuc> {
  const cuerpo = `<rEnviConsRUC xmlns="${SIFEN_NS}"><dId>${nuevoId()}</dId><dRUCCons>${ruc}</dRUCCons></rEnviConsRUC>`;
  // SIFEN a veces responde 0160 (XML mal formado) a consultas seguidas: se reintenta con pausa
  let r = await post(ambiente, SIFEN_PATHS.consultaRuc, cuerpo, cert);
  for (let i = 0; i < 3 && tag(r.body, 'dCodRes') === '0160'; i++) {
    await new Promise((ok) => setTimeout(ok, 2500));
    r = await post(ambiente, SIFEN_PATHS.consultaRuc, cuerpo.replace(/<dId>\d+<\/dId>/, `<dId>${nuevoId()}</dId>`), cert);
  }
  const codigo = tag(r.body, 'dCodRes');
  return {
    encontrado: r.status === 200 && codigo === '0502',
    codigo,
    mensaje: tag(r.body, 'dMsgRes') ?? (r.status !== 200 ? mensajeHttp(r.status, r.location) : undefined),
    ruc: tag(r.body, 'dRUCCons'),
    razonSocial: tag(r.body, 'dRazCons'),
    estado: tag(r.body, 'dDesEstCons'),
    facturadorElectronico: tag(r.body, 'dRUCFactElec') === 'S',
  };
}

// ---------------------------------------------------------------------------
// Envío asincrónico por lote (siRecepLoteDE + siConsLoteDE)
// ---------------------------------------------------------------------------

const TABLA_CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(b: Buffer): number {
  let c = 0xffffffff;
  for (const x of b) c = TABLA_CRC[(c ^ x) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ArchivoZip {
  nombre: string; // ruta dentro del ZIP, con "/" para carpetas
  contenido: Buffer | string;
  fecha?: Date;
}

/** Fecha y hora en formato MS-DOS (la que usa el ZIP), en hora local del servidor. */
function fechaDos(f: Date): { hora: number; dia: number } {
  const anio = Math.min(Math.max(f.getFullYear(), 1980), 2107);
  return {
    hora: (f.getHours() << 11) | (f.getMinutes() << 5) | Math.floor(f.getSeconds() / 2),
    dia: ((anio - 1980) << 9) | ((f.getMonth() + 1) << 5) | f.getDate(),
  };
}

/** ZIP (deflate) con varios archivos, sin dependencias. Hasta 65535 archivos y 4 GB. */
export function zipArchivos(archivos: ArchivoZip[]): Buffer {
  if (archivos.length > 0xffff) throw new Error('Demasiados archivos para un ZIP');
  const partes: Buffer[] = [];
  const centrales: Buffer[] = [];
  let desplazamiento = 0;
  for (const a of archivos) {
    const contenido = typeof a.contenido === 'string' ? Buffer.from(a.contenido, 'utf8') : a.contenido;
    const datos = deflateRawSync(contenido);
    const n = Buffer.from(a.nombre, 'utf8');
    const crc = crc32(contenido);
    const { hora, dia } = fechaDos(a.fecha ?? new Date());
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // versión
    local.writeUInt16LE(0x0800, 6); // nombre en UTF-8
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(hora, 10);
    local.writeUInt16LE(dia, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(datos.length, 18);
    local.writeUInt32LE(contenido.length, 22);
    local.writeUInt16LE(n.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(hora, 12);
    central.writeUInt16LE(dia, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(datos.length, 20);
    central.writeUInt32LE(contenido.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(desplazamiento, 42); // dónde empieza el encabezado local
    partes.push(local, n, datos);
    centrales.push(central, n);
    desplazamiento += local.length + n.length + datos.length;
    if (desplazamiento > 0xffffffff) throw new Error('El ZIP supera 4 GB: exporte un período más corto');
  }
  const tamCentral = centrales.reduce((t, b) => t + b.length, 0);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(archivos.length, 8);
  fin.writeUInt16LE(archivos.length, 10);
  fin.writeUInt32LE(tamCentral, 12);
  fin.writeUInt32LE(desplazamiento, 16);
  return Buffer.concat([...partes, ...centrales, fin]);
}

/** ZIP con un solo archivo: SIFEN recibe el lote comprimido en base64. */
export function zipUnArchivo(nombre: string, contenido: Buffer): Buffer {
  return zipArchivos([{ nombre, contenido, fecha: new Date(1980, 0, 1) }]);
}

export interface RespuestaLote extends RespuestaSifen {
  protocoloLote?: string; // dProtConsLote: número para consultar el resultado
}

/** Código de siRecepLoteDE: lote recibido y encolado para procesar. */
export const LOTE_RECIBIDO = '0300';

/** Envío de hasta 50 DE en un lote (siRecepLoteDE). El resultado se consulta luego con consultarLote. */
export async function enviarLoteDE(ambiente: Ambiente, xmlsFirmados: string[], cert: Certificado): Promise<RespuestaLote> {
  if (!xmlsFirmados.length || xmlsFirmados.length > 50) throw new Error('Un lote lleva entre 1 y 50 documentos');
  const lote = `<rLoteDE>${xmlsFirmados.map(sinDeclaracion).join('')}</rLoteDE>`;
  const zip = zipUnArchivo('lote.xml', Buffer.from(lote, 'utf8')).toString('base64');
  const cuerpo = `<rEnvioLote xmlns="${SIFEN_NS}"><dId>${nuevoId()}</dId><xDE>${zip}</xDE></rEnvioLote>`;
  const r = await post(ambiente, SIFEN_PATHS.recibeLote, cuerpo, cert);
  const res: RespuestaLote = interpretar(r.status, r.body, r.location);
  res.protocoloLote = tag(r.body, 'dProtConsLote');
  res.ok = r.status === 200 && res.codigo === LOTE_RECIBIDO && !!res.protocoloLote && res.protocoloLote !== '0';
  return res;
}

export interface ResultadoDeLote {
  cdc: string;
  estado?: string; // dEstRes
  codigo?: string;
  mensaje?: string;
  protocolo?: string;
}

export interface RespuestaConsultaLote {
  codigo?: string; // dCodResLot: 0361 en proceso, 0362 concluido, 0360/0364 no encontrado o extemporáneo
  mensaje?: string;
  resultados: ResultadoDeLote[];
  xml: string;
  httpStatus: number;
}

/** Consulta del resultado de un lote (siConsLoteDE). */
export async function consultarLote(ambiente: Ambiente, protocoloLote: string, cert: Certificado): Promise<RespuestaConsultaLote> {
  const cuerpo = `<rEnviConsLoteDe xmlns="${SIFEN_NS}"><dId>${nuevoId()}</dId><dProtConsLote>${protocoloLote}</dProtConsLote></rEnviConsLoteDe>`;
  const r = await post(ambiente, SIFEN_PATHS.consultaLote, cuerpo, cert);
  const resultados = [...r.body.matchAll(/<(?:\w+:)?gResProcLote>([\s\S]*?)<\/(?:\w+:)?gResProcLote>/g)].map(([, g]) => ({
    cdc: tag(g, 'id') ?? '',
    estado: tag(g, 'dEstRes'),
    codigo: tag(g, 'dCodRes'),
    mensaje: tag(g, 'dMsgRes'),
    protocolo: tag(g, 'dProtAut'),
  }));
  return {
    codigo: tag(r.body, 'dCodResLot'),
    mensaje: tag(r.body, 'dMsgResLot') ?? (r.status !== 200 ? mensajeHttp(r.status, r.location) : undefined),
    resultados,
    xml: r.body,
    httpStatus: r.status,
  };
}
