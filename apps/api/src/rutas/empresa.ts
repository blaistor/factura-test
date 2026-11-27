import crypto from 'node:crypto';
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import type { Empresa } from '@prisma/client';
import { prisma } from '../db.js';
import { empresaDe, soloRoles } from '../auth.js';
import { ah, HttpError } from '../http.js';
import { cifrar, sha256 } from '../cifrado.js';
import { calcularDV } from '../sifen/dv.js';
import { cargarCertificado } from '../sifen/certificado.js';
import { consultarRUC } from '../sifen/soap.js';
import { actividadesDe } from '../sifen/xml.js';
import { TIPOS_IMPUESTO } from '../sifen/constantes.js';
import { ambienteSeguro, certificadoDe } from '../servicios/emision.js';
import { correoDePrueba, correoPublico, guardarConfigCorreo } from '../servicios/correo.js';

export const BLOQUEO_PRUEBAS =
  'Esta empresa está bloqueada en el ambiente de pruebas. Solo el superadmin puede quitar el bloqueo "Solo ambiente de pruebas".';

/** Nunca exponer secretos al cliente. */
export function empresaPublica(e: Empresa) {
  const { cscCifrado, certificadoCifrado, certPasswordCifrado, apiKeyHash, ...resto } = e;
  return {
    ...resto,
    actividades: actividadesDe(e),
    tieneCsc: !!cscCifrado,
    tieneCertificado: !!certificadoCifrado,
    tieneApiKey: !!apiKeyHash,
  };
}

const empresaBase = z.object({
  ruc: z.string().regex(/^\d{1,8}$/, 'RUC sin DV, solo números'),
  razonSocial: z.string().min(1).max(255),
  nombreFantasia: z.string().max(255).nullish(),
  tipoContribuyente: z.coerce.number().int().min(1).max(2),
  tipoRegimen: z.coerce.number().int().nullish(),
  tipoImpuesto: z.coerce.number().int().refine((v) => v in TIPOS_IMPUESTO, 'Tipo de impuesto: 1 (IVA) o 5 (IVA - Renta)').optional(),
  direccion: z.string().min(1).max(255),
  numeroCasa: z.string().max(6).default('0'),
  departamentoCodigo: z.coerce.number().int(),
  departamentoDesc: z.string().min(1),
  ciudadCodigo: z.coerce.number().int(),
  ciudadDesc: z.string().min(1),
  telefono: z.string().min(6).max(15),
  email: z.string().email(),
  actividadCodigo: z.string().min(1).max(8).optional(),
  actividadDesc: z.string().min(1).max(300).optional(),
  // Lista completa (la primera es la principal). Reemplaza a actividadCodigo/actividadDesc.
  actividades: z
    .array(z.object({
      codigo: z.string().trim().regex(/^\d{1,8}$/, 'Falta el código de una actividad (solo números, hasta 8)'),
      descripcion: z.string().trim().min(1, 'Falta la descripción de una actividad').max(300, 'Descripción de actividad: máximo 300 caracteres'),
    }))
    .min(1, 'Cargue al menos una actividad económica')
    .max(9, 'SIFEN admite hasta 9 actividades económicas')
    .refine((l) => new Set(l.map((a) => a.codigo)).size === l.length, 'Hay códigos de actividad repetidos')
    .optional(),
  ambiente: z.enum(['test', 'prod']).default('test'),
  idCsc: z.string().regex(/^\d{4}$/).default('0001'),
});

/** Pasa la lista de actividades a los campos guardados: principal + secundarias (JSON). */
function conActividades<T extends z.infer<typeof empresaBase>>({ actividades, ...d }: T, ctx: z.RefinementCtx) {
  const lista = actividades ?? (d.actividadCodigo && d.actividadDesc ? [{ codigo: d.actividadCodigo, descripcion: d.actividadDesc }] : null);
  if (!lista) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Cargue al menos una actividad económica', path: ['actividades'] });
    return z.NEVER;
  }
  const [principal, ...resto] = lista;
  return { ...d, actividadCodigo: principal.codigo, actividadDesc: principal.descripcion, actividadesSecundarias: JSON.stringify(resto) };
}

const empresaSchema = empresaBase.transform(conActividades);

// ---------- Empresa actual (la del usuario logueado) ----------
export const empresaActual = Router();

empresaActual.get('/', ah(async (req, res) => {
  const e = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaDe(req) } });
  res.json(empresaPublica(e));
}));

empresaActual.put('/', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const data = empresaSchema.parse(req.body);
  const actual = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaDe(req) } });
  if (actual.soloPruebas && data.ambiente !== 'test') throw new HttpError(409, BLOQUEO_PRUEBAS);
  const e = await prisma.empresa.update({ where: { id: actual.id }, data: { ...data, dv: calcularDV(data.ruc) } });
  res.json(empresaPublica(e));
}));

empresaActual.put('/csc', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const { idCsc, csc } = z.object({ idCsc: z.string().regex(/^\d{4}$/), csc: z.string().min(16).max(64) }).parse(req.body);
  const e = await prisma.empresa.update({ where: { id: empresaDe(req) }, data: { idCsc, cscCifrado: cifrar(csc) } });
  res.json(empresaPublica(e));
}));

empresaActual.put('/certificado', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const { archivoBase64, password } = z
    .object({ archivoBase64: z.string().min(10), password: z.string().min(1) })
    .parse(req.body);
  const p12 = Buffer.from(archivoBase64, 'base64');
  let info;
  try {
    info = cargarCertificado(p12, password);
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : 'Certificado inválido');
  }
  if (info.vence < new Date()) throw new HttpError(400, 'El certificado está vencido');
  const e = await prisma.empresa.update({
    where: { id: empresaDe(req) },
    data: {
      certificadoCifrado: cifrar(p12),
      certPasswordCifrado: cifrar(password),
      certificadoTitular: info.titular,
      certificadoVence: info.vence,
    },
  });
  res.json(empresaPublica(e));
}));

/** Genera una nueva API key para integraciones. Se muestra UNA sola vez. */
// Servidor de correo (SMTP) para enviar el KuDE a los clientes. La contraseña nunca se devuelve.
empresaActual.get('/correo', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  res.json(correoPublico(await prisma.configCorreo.findUnique({ where: { empresaId: empresaDe(req) } })));
}));

empresaActual.put('/correo', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  res.json(await guardarConfigCorreo(empresaDe(req), req.body));
}));

empresaActual.post('/correo/prueba', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const { para } = z.object({ para: z.string().min(1, 'Indique a qué correo enviar la prueba') }).parse(req.body ?? {});
  res.json(await correoDePrueba(empresaDe(req), para));
}));

empresaActual.post('/api-key', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const clave = 'kh_' + crypto.randomBytes(24).toString('base64url');
  await prisma.empresa.update({
    where: { id: empresaDe(req) },
    data: { apiKeyHash: sha256(clave), apiKeyPrefijo: clave.slice(0, 8) },
  });
  res.json({ apiKey: clave });
}));

// ---------- Empresas: el superusuario ve todas; el administrador, solo las asignadas ----------
// Consulta un RUC en SIFEN (en el ambiente de la empresa): existe, razón social y estado
empresaActual.get('/consulta-ruc/:ruc', ah(async (req, res) => {
  const ruc = z.string().regex(/^\d{1,8}$/, 'RUC sin DV, solo números').parse(req.params.ruc);
  const e = await prisma.empresa.findUniqueOrThrow({ where: { id: empresaDe(req) } });
  res.json({ ...(await consultarRUC(ambienteSeguro(e), ruc, certificadoDe(e))), dv: calcularDV(ruc) });
}));

export const empresasAdmin = Router();

empresasAdmin.get('/', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
  const lista = await prisma.empresa.findMany({
    where: req.ctx.rol === 'superadmin' ? {} : { id: { in: req.ctx.empresasPermitidas } },
    orderBy: { createdAt: 'desc' },
    include: { _count: { select: { documentos: true, asignaciones: true } } },
  });
  res.json(lista.map((e) => ({ ...empresaPublica(e), _count: { documentos: e._count.documentos, usuarios: e._count.asignaciones } })));
}));

// Crear, activar/desactivar y bloqueo de pruebas: solo superusuario
empresasAdmin.post('/', soloRoles('superadmin'), ah(async (req, res) => {
  const { admin, ...data } = empresaBase
    .extend({
      soloPruebas: z.boolean().default(true),
      // Opcional: también se pueden asignar administradores después desde Usuarios
      admin: z.object({ nombre: z.string().min(1), email: z.string().min(1), password: z.string().min(4) }).optional(),
    })
    .transform(conActividades)
    .parse(req.body);
  if (data.soloPruebas && data.ambiente !== 'test') throw new HttpError(400, BLOQUEO_PRUEBAS);
  const e = await prisma.empresa.create({
    data: {
      ...data,
      dv: calcularDV(data.ruc),
      ...(admin
        ? {
            asignaciones: {
              create: {
                usuario: {
                  create: { nombre: admin.nombre, email: admin.email.trim().toLowerCase(), passwordHash: await bcrypt.hash(admin.password, 10), rol: 'admin' },
                },
              },
            },
          }
        : {}),
    },
  });
  res.status(201).json(empresaPublica(e));
}));

/** Activa o quita el bloqueo "Solo ambiente de pruebas". Al activarlo, fuerza el ambiente de pruebas. */
empresasAdmin.patch('/:id/solo-pruebas', soloRoles('superadmin'), ah(async (req, res) => {
  const { soloPruebas } = z.object({ soloPruebas: z.boolean() }).parse(req.body);
  const e = await prisma.empresa.update({
    where: { id: req.params.id },
    data: soloPruebas ? { soloPruebas, ambiente: 'test' } : { soloPruebas },
  });
  res.json(empresaPublica(e));
}));

empresasAdmin.patch('/:id/activa', soloRoles('superadmin'), ah(async (req, res) => {
  const { activa } = z.object({ activa: z.boolean() }).parse(req.body);
  res.json(empresaPublica(await prisma.empresa.update({ where: { id: req.params.id }, data: { activa } })));
}));
