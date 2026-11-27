import { Router } from 'express';
import { z, type ZodTypeAny } from 'zod';
import { prisma } from '../db.js';
import { empresaDe, soloRoles } from '../auth.js';
import { ah, HttpError } from '../http.js';
import { calcularDV } from '../sifen/dv.js';

/** CRUD genérico por empresa (multi-tenant: siempre filtra por empresaId). */
function crud(
  modelo: 'cliente' | 'producto',
  schema: ZodTypeAny,
  opciones: { buscar?: string[]; preparar?: (d: Record<string, unknown>) => Record<string, unknown> } = {},
) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const m = (prisma as any)[modelo];
  const r = Router();
  const preparar = opciones.preparar ?? ((d) => d);

  r.get('/', ah(async (req, res) => {
    const empresaId = empresaDe(req);
    const q = String(req.query.q ?? '').trim();
    const where = {
      empresaId,
      ...(q && opciones.buscar ? { OR: opciones.buscar.map((c) => ({ [c]: { contains: q } })) } : {}),
    };
    res.json(await m.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 }));
  }));

  r.post('/', soloRoles('superadmin', 'admin', 'usuario', 'api'), ah(async (req, res) => {
    const data = preparar(schema.parse(req.body));
    res.status(201).json(await m.create({ data: { ...data, empresaId: empresaDe(req) } }));
  }));

  r.put('/:id', soloRoles('superadmin', 'admin', 'usuario', 'api'), ah(async (req, res) => {
    const empresaId = empresaDe(req);
    const existe = await m.findFirst({ where: { id: req.params.id, empresaId } });
    if (!existe) throw new HttpError(404, 'No encontrado');
    const data = preparar(schema.parse(req.body));
    res.json(await m.update({ where: { id: req.params.id }, data }));
  }));

  r.delete('/:id', soloRoles('superadmin', 'admin'), ah(async (req, res) => {
    const empresaId = empresaDe(req);
    const { count } = await m.deleteMany({ where: { id: req.params.id, empresaId } });
    if (!count) throw new HttpError(404, 'No encontrado');
    res.status(204).end();
  }));

  return r;
}

const opc = <T extends ZodTypeAny>(s: T) => s.nullish().transform((v) => (v === '' ? null : v));

export const clientes = crud(
  'cliente',
  z.object({
    contribuyente: z.boolean(),
    tipoContribuyente: z.coerce.number().int().min(1).max(2).nullish(),
    ruc: opc(z.string().regex(/^\d{0,8}$/, 'RUC sin DV, solo números')),
    dv: z.coerce.number().int().min(0).max(9).nullish(),
    tipoDocIdentidad: z.coerce.number().int().nullish(),
    numeroDocumento: opc(z.string().max(20)),
    razonSocial: z.string().min(1).max(255),
    tipoOperacion: z.coerce.number().int().min(1).max(4).default(2),
    email: opc(z.string().email().or(z.literal(''))),
    telefono: opc(z.string().max(20)),
    direccion: opc(z.string().max(255)),
    numeroCasa: opc(z.string().max(6)),
    pais: z.string().regex(/^[A-Z]{3}$/, 'País: código ISO de 3 letras').default('PRY'),
  }),
  {
    buscar: ['razonSocial', 'ruc', 'numeroDocumento'],
    preparar: (d) => {
      if (d.tipoOperacion === 4) {
        if (d.contribuyente)
          throw new HttpError(400, 'Cliente del exterior (B2F): desmarque "Es contribuyente" y cargue su pasaporte o documento extranjero, sin DV');
        if (!d.direccion) throw new HttpError(400, 'Para clientes del exterior (B2F) la dirección es obligatoria');
        if (d.pais === 'PRY') throw new HttpError(400, 'Para clientes del exterior (B2F) elija el país del cliente');
      } else if (d.pais !== 'PRY' && d.contribuyente) {
        throw new HttpError(400, 'Un contribuyente con RUC paraguayo debe tener país Paraguay');
      }
      if (!d.contribuyente && d.tipoDocIdentidad !== 5 && !d.numeroDocumento) throw new HttpError(400, 'Número de documento requerido');
      if (d.contribuyente && !d.ruc) throw new HttpError(400, 'RUC requerido para contribuyentes');
      return d.contribuyente && d.ruc ? { ...d, dv: d.dv ?? calcularDV(String(d.ruc)) } : d;
    },
  },
);

export const productos = crud(
  'producto',
  z.object({
    codigo: z.string().min(1).max(50),
    descripcion: z.string().min(1).max(2000),
    unidadMedida: z.coerce.number().int().default(77),
    precio: z.coerce.number().nonnegative(),
    tasaIva: z.coerce.number().refine((v) => [0, 5, 10].includes(v), 'Tasa IVA: 0, 5 o 10'),
    codigoBarras: z.string().trim().max(50).nullish().transform((v) => v || null),
    activo: z.boolean().default(true),
  }),
  { buscar: ['codigo', 'descripcion'] },
);
