// Respuestas de la API a errores del cliente (hallados con la colección de Postman contra sifen-test).
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { crearEmpresa, usarBaseTemporal } from './ayuda.js';

vi.mock('../src/sifen/soap.js', () => ({ enviarDE: vi.fn(), consultarDE: vi.fn(), enviarEvento: vi.fn(), consultarRUC: vi.fn() }));

const limpiar = usarBaseTemporal('respuestas');
const { prisma } = await import('../src/db.js');
const { app } = await import('../src/app.js');
const { sha256 } = await import('../src/cifrado.js');

const CLAVE = 'kh_prueba_respuestas';
let server: Server;
let base = '';
let empresa: Awaited<ReturnType<typeof crearEmpresa>>;
let timbradoNR = '';

const llamar = async (ruta: string, cuerpo: string) => {
  const r = await fetch(`${base}/api${ruta}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-API-Key': CLAVE }, body: cuerpo });
  return { status: r.status, json: await r.json() };
};
const ultimoNR = async () => (await prisma.timbrado.findUniqueOrThrow({ where: { id: timbradoNR } })).ultimoNumero;

const lugar = { direccion: 'AVDA. MARISCAL LOPEZ', numeroCasa: '1500', departamentoCodigo: 1, departamentoDesc: 'CAPITAL', ciudadCodigo: 1, ciudadDesc: 'ASUNCION (DISTRITO)' };
const remision = (receptor: Record<string, unknown>) => ({
  receptor: { contribuyente: true, tipoOperacion: 1, direccion: 'Calle 1', ...receptor },
  items: [{ descripcion: 'Cajas', cantidad: 3 }],
  motivo: 7,
  kmRecorridos: 10,
  traslado: {
    tipoTransporte: 1, responsableFlete: 1, fechaInicio: '2026-11-25', fechaFin: '2026-11-26', entrega: lugar,
    vehiculo: { tipo: 'CAMION', marca: 'MERCEDES', numero: 'ABC123' },
    transportista: { contribuyente: true, nombre: 'TRANSPORTES S.A.', ruc: '80069563', dv: 4, domicilioFiscal: 'Asuncion',
      chofer: { documento: '3000000', nombre: 'CHOFER', direccion: 'Asuncion' } },
  },
});

beforeAll(async () => {
  empresa = await crearEmpresa('80000020', 'RESPUESTAS S.A.');
  await prisma.empresa.update({ where: { id: empresa.id }, data: { apiKeyHash: sha256(CLAVE) } });
  timbradoNR = (await prisma.timbrado.create({ data: { empresaId: empresa.id, numero: '12345678', fechaInicio: new Date('2026-01-01T12:00:00Z'), tipoDocumento: 7 } })).id;
  await new Promise<void>((ok) => { server = app.listen(0, () => ok()); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server.close();
  await prisma.$disconnect();
  limpiar();
});

describe('XML, KuDE y CDC en la respuesta de la emisión', () => {
  const FACT = { items: [{ descripcion: 'Servicio', cantidad: 1, precioUnitario: 110000, tasaIva: 10 }], enviar: false };
  const ultimaFactura = async () => (await prisma.timbrado.findFirstOrThrow({ where: { empresaId: empresa.id, tipoDocumento: 1 } })).ultimoNumero;
  const get = async (ruta: string) => {
    const r = await fetch(`${base}/api${ruta}`, { headers: { 'X-API-Key': CLAVE } });
    return { status: r.status, json: await r.json() };
  };

  it('sin pedirlos: CDC y enlaces, sin archivos', async () => {
    const r = await llamar('/documentos', JSON.stringify(FACT));
    expect(r.status).toBe(201);
    expect(r.json.cdc).toMatch(/^\d{44}$/);
    expect(r.json.enlaces).toEqual({ xml: `/api/documentos/${r.json.id}/xml`, kude: `/api/documentos/${r.json.id}/kude` });
    expect(r.json.xml).toBeUndefined();
    expect(r.json.kude).toBeUndefined();
  });

  it('?incluir=xml,kude,respuesta: XML firmado y KuDE en base64', async () => {
    const r = await llamar('/documentos?incluir=xml,kude,respuesta', JSON.stringify(FACT));
    expect(r.status).toBe(201);
    expect(r.json.xml).toContain(`Id="${r.json.cdc}"`);
    expect(r.json.xml).toContain('<Signature');
    expect(r.json.kude.nombre).toBe(`${r.json.cdc}.pdf`);
    expect(r.json.kude.tipo).toBe('application/pdf');
    expect(Buffer.from(r.json.kude.base64, 'base64').subarray(0, 4).toString()).toBe('%PDF');
    expect(r.json.respuestaSifen).toBeNull(); // no se envió
  });

  it('"incluir" en el cuerpo (lista) también vale', async () => {
    const r = await llamar('/documentos', JSON.stringify({ ...FACT, incluir: ['xml'] }));
    expect(r.status).toBe(201);
    expect(r.json.xml).toContain('<rDE');
    expect(r.json.kude).toBeUndefined();
  });

  it('valor inválido: 400 antes de emitir, sin consumir número', async () => {
    const antes = await ultimaFactura();
    const r = await llamar('/documentos?incluir=pdf', JSON.stringify(FACT));
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/incluir: valor no válido \(pdf\)/);
    expect(await ultimaFactura()).toBe(antes);
  });

  it('remisión y detalle del documento también los devuelven', async () => {
    const nr = await llamar('/documentos/remisiones?incluir=kude', JSON.stringify(remision({ ruc: '80000020', razonSocial: 'RESPUESTAS S.A.' })));
    expect(nr.status).toBe(201);
    expect(Buffer.from(nr.json.kude.base64, 'base64').subarray(0, 4).toString()).toBe('%PDF');
    const d = await get(`/documentos/${nr.json.id}?incluir=xml`);
    expect(d.status).toBe(200);
    expect(d.json.xml).toContain(nr.json.cdc);
  });
});

describe('JSON mal formado', () => {
  it('responde 400 con un mensaje claro, no 500', async () => {
    const r = await llamar('/documentos', '{"items": [ {"descripcion": "x", ');
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/JSON inválido/);
  });
});

describe('Nota de remisión: traslado entre locales (motivo 7)', () => {
  it('con otro RUC de destinatario: 400 antes de emitir, sin consumir número', async () => {
    const antes = await ultimoNR();
    const r = await llamar('/documentos/remisiones', JSON.stringify(remision({ ruc: '80069563', razonSocial: 'OTRA S.A.' })));
    expect(r.status).toBe(400);
    expect(r.json.error).toMatch(/misma empresa \(RUC 80000020-/);
    expect(await ultimoNR()).toBe(antes);
  });
  it('sin RUC (no contribuyente): 400', async () => {
    const r = await llamar('/documentos/remisiones', JSON.stringify(remision({ contribuyente: false, tipoOperacion: 2, tipoDocIdentidad: 1, numeroDocumento: '1234567', razonSocial: 'Juan' })));
    expect(r.status).toBe(400);
  });
  it('a la misma empresa: se emite', async () => {
    const r = await llamar('/documentos/remisiones', JSON.stringify(remision({ ruc: '80000020', razonSocial: 'RESPUESTAS S.A.' })));
    expect(r.status).toBe(201);
    expect(r.json.tipoDocumento).toBe(7);
  });
});
