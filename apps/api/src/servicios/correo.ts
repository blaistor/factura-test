import nodemailer from 'nodemailer';
import { z } from 'zod';
import type { ConfigCorreo, Documento, Empresa } from '@prisma/client';
import { prisma } from '../db.js';
import { cifrar, descifrarTexto } from '../cifrado.js';
import { HttpError } from '../http.js';
import { TIPOS_DOCUMENTO } from '../sifen/constantes.js';
import { cdcLegible } from '../sifen/cdc.js';
import { generarKude } from './kude.js';
import { disenoPara } from '../rutas/plantillas.js';

/**
 * Envío del KuDE (PDF) y del XML firmado al cliente por correo, con el servidor SMTP de cada empresa.
 * Solo documentos aprobados por SIFEN. Un error de correo nunca afecta al documento: queda anotado
 * en el documento (correoEstado / correoMensaje) y se puede reenviar.
 */

export const configCorreoSchema = z.object({
  host: z.string().trim().min(1, 'Servidor SMTP requerido').max(255),
  puerto: z.coerce.number().int().min(1).max(65535).default(587),
  seguro: z.boolean().default(false),
  usuario: z.string().trim().max(255).nullish().transform((v) => v || null),
  /** Ausente = no cambiar; "" o null = quitar. Nunca se devuelve. */
  password: z.string().max(255).nullish(),
  remitente: z.string().trim().email('Correo del remitente inválido'),
  remitenteNombre: z.string().trim().max(100).nullish().transform((v) => v || null),
  copiaOculta: z.string().trim().email('Copia oculta: correo inválido').nullish().or(z.literal('')).transform((v) => v || null),
  envioAutomatico: z.boolean().default(false),
  activo: z.boolean().default(true),
});

/** Configuración sin la contraseña. */
export function correoPublico(c: ConfigCorreo | null) {
  if (!c) return null;
  const { passwordCifrado, ...resto } = c;
  return { ...resto, tienePassword: !!passwordCifrado };
}

export async function guardarConfigCorreo(empresaId: string, body: unknown) {
  const { password, ...d } = configCorreoSchema.parse(body);
  const pass = password === undefined ? {} : { passwordCifrado: password ? cifrar(password) : null };
  const c = await prisma.configCorreo.upsert({
    where: { empresaId },
    create: { empresaId, ...d, ...pass },
    update: { ...d, ...pass },
  });
  return correoPublico(c);
}

function transporte(c: ConfigCorreo) {
  return nodemailer.createTransport({
    host: c.host,
    port: c.puerto,
    secure: c.seguro,
    auth: c.usuario ? { user: c.usuario, pass: c.passwordCifrado ? descifrarTexto(c.passwordCifrado) : '' } : undefined,
    // Tiempos cortos: el envío a SIFEN no debe quedar esperando a un servidor de correo lento
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000,
  });
}

const remitenteDe = (c: ConfigCorreo, e: Pick<Empresa, 'razonSocial'>) => ({ name: c.remitenteNombre || e.razonSocial, address: c.remitente });

/** En la instalación/empresa de pruebas el asunto lo aclara: esos documentos no tienen validez fiscal. */
const prefijoPrueba = (e: Pick<Empresa, 'ambiente'>) => (e.ambiente === 'prod' ? '' : '[PRUEBA - sin validez fiscal] ');

export function validarCorreos(lista: string[]): string[] {
  const limpia = [...new Set(lista.map((s) => s.trim()).filter(Boolean))];
  const mal = limpia.filter((s) => !z.string().email().safeParse(s).success);
  if (mal.length) throw new HttpError(400, `Correo inválido: ${mal.join(', ')}`);
  return limpia;
}

/** Correo de prueba para verificar la configuración. */
export async function correoDePrueba(empresaId: string, para: string) {
  const [destino] = validarCorreos([para]);
  if (!destino) throw new HttpError(400, 'Indique a qué correo enviar la prueba');
  const e = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId }, include: { configCorreo: true } });
  if (!e.configCorreo) throw new HttpError(400, 'Primero guarde la configuración de correo');
  try {
    await transporte(e.configCorreo).sendMail({
      from: remitenteDe(e.configCorreo, e),
      to: destino,
      subject: `Prueba de correo - B-Factura - ${e.razonSocial}`,
      text: `Este es un correo de prueba de B-Factura.\nLa configuración de correo de ${e.razonSocial} funciona.`,
    });
  } catch (err) {
    throw new HttpError(502, `No se pudo enviar: ${mensajeError(err)}`);
  }
  return { ok: true, para: destino };
}

function mensajeError(err: unknown): string {
  const e = err as { code?: string; responseCode?: number; response?: string; message?: string };
  if (e.code === 'EAUTH') return 'usuario o contraseña del correo rechazados por el servidor SMTP';
  if (e.code === 'ETIMEDOUT' || e.code === 'ECONNECTION' || e.code === 'ESOCKET') return `no se pudo conectar al servidor SMTP (${e.message ?? e.code})`;
  return e.response || e.message || String(err);
}

type DocConEmpresa = Documento & { empresa: Empresa & { configCorreo: ConfigCorreo | null } };

/**
 * Envía el KuDE y el XML del documento. `para`: destinatarios; si no se indican, el correo del receptor.
 * Devuelve el documento con el resultado anotado. Lanza error solo por datos inválidos (no por fallas del SMTP).
 */
export async function enviarCorreoDocumento(empresaId: string, id: string, para?: string[]) {
  const doc = (await prisma.documento.findFirst({ where: { id, empresaId }, include: { empresa: { include: { configCorreo: true } } } })) as DocConEmpresa | null;
  if (!doc) throw new HttpError(404, 'Documento no encontrado');
  if (!['aprobado', 'aprobado_obs'].includes(doc.estado)) throw new HttpError(409, 'Solo se envían por correo documentos aprobados por SIFEN');
  const cfg = doc.empresa.configCorreo;
  if (!cfg || !cfg.activo) throw new HttpError(400, 'La empresa no tiene configurado el envío por correo (Configuración → Correo)');

  const receptor = JSON.parse(doc.datosJson).receptor ?? {};
  const destinos = validarCorreos(para?.length ? para : receptor.email ? [String(receptor.email)] : []);
  const anotar = (data: { correoEstado: string; correoMensaje?: string | null; correoPara?: string | null; correoEnviadoAt?: Date }) =>
    prisma.documento.update({ where: { id: doc.id }, data });
  if (!destinos.length) return anotar({ correoEstado: 'sin_correo', correoMensaje: 'El cliente no tiene correo electrónico', correoPara: null });

  const tipo = TIPOS_DOCUMENTO[doc.tipoDocumento] ?? 'Documento electrónico';
  const nombre = `${tipo.split(' ')[0]}-${doc.numeroCompleto}`.replace(/[^\w.-]+/g, '_');
  try {
    const pdf = await generarKude(doc, await disenoPara(empresaId, doc.tipoDocumento));
    const e = doc.empresa;
    await transporte(cfg).sendMail({
      from: remitenteDe(cfg, e),
      to: destinos,
      bcc: cfg.copiaOculta || undefined,
      subject: `${prefijoPrueba(e)}${tipo} N° ${doc.numeroCompleto} - ${e.razonSocial}`,
      text: [
        `Estimado cliente${receptor.razonSocial ? ` ${receptor.razonSocial}` : ''}:`,
        '',
        `Adjuntamos su ${tipo.toLowerCase()} N° ${doc.numeroCompleto} emitida por ${e.razonSocial} (RUC ${e.ruc}-${e.dv}).`,
        '',
        `CDC: ${cdcLegible(doc.cdc)}`,
        `Consulte su validez en SIFEN: ${doc.qrUrl}`,
        '',
        'Se adjuntan el KuDE (PDF) y el documento electrónico (XML).',
        prefijoPrueba(e) ? '\nDocumento emitido en el ambiente de PRUEBAS de SIFEN: no tiene validez fiscal.' : '',
      ].join('\n'),
      attachments: [
        { filename: `${nombre}.pdf`, content: pdf, contentType: 'application/pdf' },
        { filename: `${nombre}.xml`, content: doc.xmlFirmado, contentType: 'application/xml' },
      ],
    });
    return anotar({ correoEstado: 'enviado', correoMensaje: null, correoPara: destinos.join(', '), correoEnviadoAt: new Date() });
  } catch (err) {
    return anotar({ correoEstado: 'error', correoMensaje: `No se pudo enviar: ${mensajeError(err)}`, correoPara: destinos.join(', ') });
  }
}

/**
 * Después de aprobarse un documento: lo envía si la emisión lo pidió (notificarMail true) o si la
 * empresa tiene el envío automático y la emisión no lo prohibió (notificarMail false). Nunca lanza.
 */
export async function notificarSiCorresponde<T extends Documento>(empresaId: string, doc: T): Promise<T> {
  try {
    if (!['aprobado', 'aprobado_obs'].includes(doc.estado) || doc.correoEstado === 'enviado' || doc.notificarMail === false) return doc;
    const cfg = await prisma.configCorreo.findUnique({ where: { empresaId } });
    if (!cfg?.activo) {
      if (doc.notificarMail) return { ...doc, ...(await prisma.documento.update({ where: { id: doc.id }, data: { correoEstado: 'error', correoMensaje: 'La empresa no tiene configurado el envío por correo' } })) };
      return doc;
    }
    if (!doc.notificarMail && !cfg.envioAutomatico) return doc;
    const r = await enviarCorreoDocumento(empresaId, doc.id);
    return { ...doc, correoEstado: r.correoEstado, correoPara: r.correoPara, correoMensaje: r.correoMensaje, correoEnviadoAt: r.correoEnviadoAt };
  } catch {
    return doc;
  }
}
