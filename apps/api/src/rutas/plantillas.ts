import { Router } from 'express';
import { z } from 'zod';
import type { Plantilla } from '@prisma/client';
import { prisma } from '../db.js';
import { empresaDe, soloRoles } from '../auth.js';
import { ah, HttpError } from '../http.js';
import { DISENO_POR_DEFECTO, generarKude, type DisenoKude, type DocumentoKude } from '../servicios/kude.js';
import { calcularDocumento } from '../sifen/calculos.js';
import { SIFEN_URLS } from '../sifen/constantes.js';

/**
 * Plantillas de impresión del KuDE. Sin código: solo opciones de diseño.
 * Cada empresa puede tener varias; la marcada "por defecto" se usa para su tipo de documento
 * (también en los PDF pedidos por la API de integración).
 */
export const plantillas = Router();

const TAM_MAX_LOGO = 500 * 1024;

const disenoSchema = z.object({
  formato: z.enum(['A4', 'TICKET']).default('A4'),
  fuente: z.enum(['Helvetica', 'Times', 'Courier']).default('Helvetica'),
  colorPrincipal: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color en formato #RRGGBB').default('#0f766e'),
  textoEncabezado: z.string().trim().max(200).nullish().transform((v) => v || null),
  textoPie: z.string().trim().max(200).nullish().transform((v) => v || null),
  mostrarCodigo: z.boolean().default(true),
  mostrarDescuento: z.boolean().default(true),
  mostrarActividad: z.boolean().default(true),
  /** data URL o base64 (png/jpg). null = quitar logo; ausente = no cambiar. */
  logoBase64: z.string().nullish(),
});

const plantillaSchema = disenoSchema.extend({
  nombre: z.string().trim().min(1).max(80),
  tipoDocumento: z.coerce.number().int().refine((v) => [1, 4, 5, 6, 7].includes(v), 'Tipo de documento inválido').default(1),
  porDefecto: z.boolean().default(false),
});

/** Decodifica y valida el logo (solo PNG o JPG, hasta 500 KB). */
function leerLogo(b64: string): { logo: Buffer; logoMime: string } {
  const buf = Buffer.from(b64.replace(/^data:[^;]+;base64,/, ''), 'base64');
  if (buf.length > TAM_MAX_LOGO) throw new HttpError(400, 'El logo no puede superar 500 KB');
  if (buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return { logo: buf, logoMime: 'image/png' };
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { logo: buf, logoMime: 'image/jpeg' };
  throw new HttpError(400, 'El logo debe ser una imagen PNG o JPG');
}

function publica(p: Plantilla, conLogo = false) {
  const { logo, ...resto } = p;
  return {
    ...resto,
    tieneLogo: !!logo,
    ...(conLogo && logo ? { logoBase64: `data:${p.logoMime ?? 'image/png'};base64,${Buffer.from(logo).toString('base64')}` } : {}),
  };
}

export function disenoDe(p: Pick<Plantilla, 'formato' | 'fuente' | 'colorPrincipal' | 'logo' | 'textoEncabezado' | 'textoPie' | 'mostrarCodigo' | 'mostrarDescuento' | 'mostrarActividad'>): DisenoKude {
  return {
    formato: p.formato as DisenoKude['formato'],
    fuente: p.fuente as DisenoKude['fuente'],
    colorPrincipal: p.colorPrincipal,
    logo: p.logo ? Buffer.from(p.logo) : null,
    textoEncabezado: p.textoEncabezado,
    textoPie: p.textoPie,
    mostrarCodigo: p.mostrarCodigo,
    mostrarDescuento: p.mostrarDescuento,
    mostrarActividad: p.mostrarActividad,
  };
}

/** Diseño a usar: la plantilla pedida, si no la por defecto del tipo de documento, si no el diseño base. */
export async function disenoPara(empresaId: string, tipoDocumento: number, plantillaId?: string): Promise<DisenoKude> {
  const p = plantillaId
    ? await prisma.plantilla.findFirst({ where: { id: plantillaId, empresaId } })
    : await prisma.plantilla.findFirst({ where: { empresaId, tipoDocumento, porDefecto: true } });
  if (plantillaId && !p) throw new HttpError(404, 'Plantilla no encontrada');
  return p ? disenoDe(p) : DISENO_POR_DEFECTO;
}

async function quitarOtrasPorDefecto(empresaId: string, tipoDocumento: number, exceptoId?: string) {
  await prisma.plantilla.updateMany({
    where: { empresaId, tipoDocumento, porDefecto: true, ...(exceptoId ? { id: { not: exceptoId } } : {}) },
    data: { porDefecto: false },
  });
}

// Lectura: todos los roles de la empresa (para elegir plantilla al descargar el PDF)
plantillas.get('/', ah(async (req, res) => {
  const lista = await prisma.plantilla.findMany({ where: { empresaId: empresaDe(req) }, orderBy: [{ tipoDocumento: 'asc' }, { nombre: 'asc' }] });
  res.json(lista.map((p) => publica(p)));
}));

plantillas.get('/:id', ah(async (req, res) => {
  const p = await prisma.plantilla.findFirst({ where: { id: req.params.id, empresaId: empresaDe(req) } });
  if (!p) throw new HttpError(404, 'Plantilla no encontrada');
  res.json(publica(p, true));
}));

/** Vista previa sin guardar: un documento de ejemplo, o uno real si se indica documentoId. */
plantillas.post('/previsualizar', ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const body = disenoSchema.extend({ documentoId: z.string().optional(), plantillaId: z.string().optional(), tipoDocumento: z.coerce.number().int().default(1) }).parse(req.body);
  let logo: Buffer | null = null;
  // La plantilla indicada tiene que ser de esta empresa (si no, 404 en vez de ignorarla)
  const p = body.plantillaId ? await prisma.plantilla.findFirst({ where: { id: body.plantillaId, empresaId } }) : null;
  if (body.plantillaId && !p) throw new HttpError(404, 'Plantilla no encontrada');
  if (body.logoBase64) logo = leerLogo(body.logoBase64).logo;
  else if (body.logoBase64 === undefined && p?.logo) logo = Buffer.from(p.logo);
  const diseno: DisenoKude = { ...body, logo };

  let doc: DocumentoKude;
  if (body.documentoId) {
    const d = await prisma.documento.findFirst({ where: { id: body.documentoId, empresaId } });
    if (!d) throw new HttpError(404, 'Documento no encontrado');
    doc = d;
  } else {
    doc = await documentoEjemplo(empresaId, body.tipoDocumento);
  }
  res.type('application/pdf').setHeader('Content-Disposition', 'inline; filename="vista-previa.pdf"');
  res.send(await generarKude(doc, diseno));
}));

// Escritura: administradores y superusuario
plantillas.post('/', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const { logoBase64, ...data } = plantillaSchema.parse(req.body);
  const logo = logoBase64 ? leerLogo(logoBase64) : {};
  // La primera plantilla de un tipo queda por defecto
  const hay = await prisma.plantilla.count({ where: { empresaId, tipoDocumento: data.tipoDocumento } });
  const porDefecto = data.porDefecto || hay === 0;
  if (porDefecto) await quitarOtrasPorDefecto(empresaId, data.tipoDocumento);
  const p = await prisma.plantilla.create({ data: { ...data, ...logo, porDefecto, empresaId } });
  res.status(201).json(publica(p));
}));

plantillas.put('/:id', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const empresaId = empresaDe(req);
  const actual = await prisma.plantilla.findFirst({ where: { id: req.params.id, empresaId } });
  if (!actual) throw new HttpError(404, 'Plantilla no encontrada');
  const { logoBase64, ...data } = plantillaSchema.parse(req.body);
  const logo = logoBase64 === null ? { logo: null, logoMime: null } : logoBase64 ? leerLogo(logoBase64) : {};
  if (data.porDefecto) await quitarOtrasPorDefecto(empresaId, data.tipoDocumento, actual.id);
  const p = await prisma.plantilla.update({ where: { id: actual.id }, data: { ...data, ...logo } });
  res.json(publica(p));
}));

plantillas.delete('/:id', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const { count } = await prisma.plantilla.deleteMany({ where: { id: req.params.id, empresaId: empresaDe(req) } });
  if (!count) throw new HttpError(404, 'Plantilla no encontrada');
  res.status(204).end();
}));

/** Documento ficticio con los datos reales del emisor, para la vista previa. */
async function documentoEjemplo(empresaId: string, tipoDocumento: number): Promise<DocumentoKude> {
  const e = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } });
  const t = await prisma.timbrado.findFirst({ where: { empresaId, activo: true }, orderBy: { createdAt: 'asc' } });
  const calculo = calcularDocumento([
    { codigo: 'SRV-001', descripcion: 'Servicio de ejemplo con descripción larga para ver el ajuste de línea', unidadMedida: 77, cantidad: 2, precioUnitario: 150000, tasaIva: 10 },
    { codigo: 'PRD-002', descripcion: 'Producto al 5%', unidadMedida: 77, cantidad: 1, precioUnitario: 105000, descuentoUnitario: 5000, tasaIva: 5 },
    { codigo: 'PRD-003', descripcion: 'Producto exento', unidadMedida: 77, cantidad: 3, precioUnitario: 20000, tasaIva: 0 },
  ]);
  const { cscCifrado, certificadoCifrado, certPasswordCifrado, apiKeyHash, ...emisor } = e;
  void cscCifrado; void certificadoCifrado; void certPasswordCifrado; void apiKeyHash;
  const cdc = '0'.repeat(44);
  return {
    tipoDocumento,
    numeroCompleto: `${t?.establecimiento ?? '001'}-${t?.puntoExpedicion ?? '001'}-0000123`,
    cdc,
    fechaEmision: new Date(),
    moneda: 'PYG',
    estado: 'generado',
    qrUrl: `${SIFEN_URLS[e.ambiente === 'prod' ? 'prod' : 'test'].qr}VISTA-PREVIA`,
    datosJson: JSON.stringify({
      emisor,
      receptor: { contribuyente: true, ruc: '80012345', dv: 0, razonSocial: 'CLIENTE DE EJEMPLO S.A.', email: 'cliente@ejemplo.com' },
      calculo,
      timbrado: { numero: t?.numero ?? '00000000', fechaInicio: (t?.fechaInicio ?? new Date()).toISOString() },
      condicion: 1,
    }),
  };
}
