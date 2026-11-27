// Aislamiento entre empresas: con usuarios de la empresa A (y su API key) se intenta leer,
// modificar o usar datos de la empresa B por todas las rutas de la API. Nada debe pasar.
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FACTURA, crearEmpresa, usarBaseTemporal } from './ayuda.js';

// SIFEN simulado: si algo llegara a enviarse, la prueba lo detecta
vi.mock('../src/sifen/soap.js', () => ({ enviarDE: vi.fn(), consultarDE: vi.fn(), enviarEvento: vi.fn(), consultarRUC: vi.fn() }));

const limpiar = usarBaseTemporal('aislamiento');
const soap = await import('../src/sifen/soap.js');
const { prisma } = await import('../src/db.js');
const { app } = await import('../src/app.js');
const { firmarToken } = await import('../src/auth.js');
const { sha256 } = await import('../src/cifrado.js');
const { emitirFactura } = await import('../src/servicios/emision.js');

let server: Server;
let base = '';
const A: Record<string, string> = {};
const B: Record<string, string> = {};
let fotoB = '';

/** Todo lo de la empresa B, para comprobar al final que nada cambió. */
async function foto(empresaId: string) {
  const [empresa, documentos, clientes, productos, timbrados, plantillas, eventos] = await Promise.all([
    prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } }),
    prisma.documento.findMany({ where: { empresaId }, orderBy: { id: 'asc' } }),
    prisma.cliente.findMany({ where: { empresaId }, orderBy: { id: 'asc' } }),
    prisma.producto.findMany({ where: { empresaId }, orderBy: { id: 'asc' } }),
    prisma.timbrado.findMany({ where: { empresaId }, orderBy: { id: 'asc' } }),
    prisma.plantilla.findMany({ where: { empresaId }, orderBy: { id: 'asc' } }),
    prisma.evento.findMany({ where: { documento: { empresaId } } }),
  ]);
  const { updatedAt, ...e } = empresa;
  void updatedAt;
  return JSON.stringify({ e, documentos, clientes, productos, timbrados, plantillas, eventos });
}

type Quien = { token?: string; apiKey?: string; empresa?: string };
async function llamar(q: Quien, metodo: string, ruta: string, body?: unknown) {
  const r = await fetch(`${base}/api${ruta}`, {
    method: metodo,
    headers: {
      'Content-Type': 'application/json',
      ...(q.token ? { Authorization: `Bearer ${q.token}` } : {}),
      ...(q.apiKey ? { 'X-API-Key': q.apiKey } : {}),
      ...(q.empresa ? { 'X-Empresa-Id': q.empresa } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const texto = await r.text();
  return { status: r.status, texto };
}

/** La respuesta no puede contener ningún identificador ni dato de la empresa B. */
function sinDatosDeB(texto: string) {
  for (const v of [B.empresa, B.ruc, B.doc, B.cdc, B.cliente, B.producto, B.plantilla, B.rango, B.usuario, 'EMPRESA B S.A.', 'Cliente de B', 'Producto de B'])
    expect(texto, `filtró dato de B: ${v}`).not.toContain(v);
}

beforeAll(async () => {
  const ea = await crearEmpresa('80000002', 'EMPRESA A S.A.');
  const eb = await crearEmpresa('80000003', 'EMPRESA B S.A.');
  A.empresa = ea.id;
  B.empresa = eb.id;
  B.ruc = '80000003';
  B.rango = eb.timbrados[0].id;
  B.numeroTimbrado = eb.timbrados[0].numero; // mismo número de timbrado en las dos empresas, a propósito

  const adminA = await prisma.usuario.create({ data: { email: 'admin-a', nombre: 'Admin A', rol: 'admin', passwordHash: 'x', asignaciones: { create: { empresaId: ea.id } } } });
  const usuarioA = await prisma.usuario.create({ data: { email: 'usuario-a', nombre: 'Usuario A', rol: 'usuario', passwordHash: 'x', asignaciones: { create: { empresaId: ea.id } } } });
  const usuarioB = await prisma.usuario.create({ data: { email: 'usuario-b', nombre: 'Usuario B', rol: 'usuario', passwordHash: 'x', asignaciones: { create: { empresaId: eb.id } } } });
  A.tokenAdmin = firmarToken(adminA.id);
  A.tokenUsuario = firmarToken(usuarioA.id);
  B.usuario = usuarioB.id;
  A.apiKey = 'kh_prueba_aislamiento_A';
  await prisma.empresa.update({ where: { id: ea.id }, data: { apiKeyHash: sha256(A.apiKey) } });

  B.cliente = (await prisma.cliente.create({ data: { empresaId: eb.id, contribuyente: false, tipoDocIdentidad: 1, numeroDocumento: '5555555', razonSocial: 'Cliente de B', tipoOperacion: 2 } })).id;
  B.producto = (await prisma.producto.create({ data: { empresaId: eb.id, codigo: 'B-1', descripcion: 'Producto de B', precio: 1000, tasaIva: 10 } })).id;
  B.plantilla = (await prisma.plantilla.create({ data: { empresaId: eb.id, nombre: 'Plantilla B', tipoDocumento: 1 } })).id;
  const docB = await emitirFactura(eb.id, { ...FACTURA, receptor: { ...FACTURA.receptor, razonSocial: 'Cliente de B' }, tipoTransaccion: 1, condicion: 1, moneda: 'PYG' } as never);
  await prisma.documento.update({ where: { id: docB.id }, data: { estado: 'aprobado' } }); // para probar NC, remisión y cancelación
  B.doc = docB.id;
  B.cdc = docB.cdc;
  // Algo propio en A, para que las listas no estén vacías
  await emitirFactura(ea.id, { ...FACTURA, tipoTransaccion: 1, condicion: 1, moneda: 'PYG' } as never);

  fotoB = await foto(eb.id);
  await new Promise<void>((ok) => {
    server = app.listen(0, () => ok());
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((ok) => server?.close(ok));
  await prisma.$disconnect();
  limpiar();
});

const quienes = (): [string, Quien][] => [
  ['administrador de A', { token: A.tokenAdmin }],
  ['usuario de A', { token: A.tokenUsuario }],
  ['API key de A', { apiKey: A.apiKey }],
];

describe.each([0, 1, 2])('aislamiento (caso %i)', (i) => {
  const actor = () => quienes()[i][1];

  it('no puede elegir la empresa B con X-Empresa-Id', async () => {
    const r = await llamar({ ...actor(), empresa: B.empresa }, 'GET', '/documentos');
    if (actor().apiKey) {
      // La API key está atada a su empresa: ignora el encabezado y devuelve solo lo de A
      expect(r.status).toBe(200);
    } else {
      expect(r.status).toBe(403);
    }
    sinDatosDeB(r.texto);
  });

  it('las listas solo muestran lo de A', async () => {
    for (const ruta of ['/documentos', '/documentos?q=B', '/clientes', '/productos', '/timbrados', '/timbrados/habilitados', '/plantillas', '/dashboard', '/empresa']) {
      const r = await llamar(actor(), 'GET', ruta);
      expect([200, 403], ruta).toContain(r.status);
      sinDatosDeB(r.texto);
    }
  });

  it('no puede leer documentos de B por id', async () => {
    for (const ruta of [`/documentos/${B.doc}`, `/documentos/${B.doc}/xml`, `/documentos/${B.doc}/kude`, `/documentos/${B.doc}/acreditable`, `/plantillas/${B.plantilla}`]) {
      const r = await llamar(actor(), 'GET', ruta);
      expect(r.status, ruta).toBe(404);
      sinDatosDeB(r.texto);
    }
  });

  it('no puede operar documentos de B (enviar, consultar, cancelar, corregir)', async () => {
    for (const [ruta, body] of [
      [`/documentos/${B.doc}/enviar`, {}],
      [`/documentos/${B.doc}/consultar`, {}],
      [`/documentos/${B.doc}/cancelar`, { motivo: 'prueba de aislamiento' }],
      [`/documentos/${B.doc}/regenerar`, { enviar: false }],
      [`/documentos/${B.doc}/correo`, { para: 'intruso@a.test' }],
    ] as const) {
      const r = await llamar(actor(), 'POST', ruta, body);
      expect(r.status, ruta).toBe(404);
      sinDatosDeB(r.texto);
    }
  });

  it('no puede usar datos de B para emitir (cliente, producto, factura de origen, plantilla)', async () => {
    const casos: [string, unknown][] = [
      ['/documentos', { ...FACTURA, receptor: undefined, clienteId: B.cliente }],
      ['/documentos', { ...FACTURA, items: [{ productoId: B.producto, cantidad: 1 }] }],
      ['/documentos/notas-credito', { documentoOrigenId: B.doc, motivo: 2 }],
      ['/plantillas/previsualizar', { documentoId: B.doc }],
      ['/plantillas/previsualizar', { plantillaId: B.plantilla }],
    ];
    for (const [ruta, body] of casos) {
      const r = await llamar(actor(), 'POST', ruta, body);
      expect([400, 403, 404], ruta).toContain(r.status);
      sinDatosDeB(r.texto);
    }
  });

  it('no puede modificar ni borrar catálogos, timbrados ni plantillas de B', async () => {
    const casos: [string, string, unknown?][] = [
      ['PUT', `/clientes/${B.cliente}`, { contribuyente: false, tipoDocIdentidad: 1, numeroDocumento: '1', razonSocial: 'X', tipoOperacion: 2 }],
      ['DELETE', `/clientes/${B.cliente}`],
      ['PUT', `/productos/${B.producto}`, { codigo: 'X', descripcion: 'X', precio: 1, tasaIva: 10 }],
      ['DELETE', `/productos/${B.producto}`],
      ['PUT', `/timbrados/rangos/${B.rango}`, { tipoDocumento: 1, establecimiento: '009', puntoExpedicion: '009', rangoDesde: 1, rangoHasta: 5 }],
      ['DELETE', `/timbrados/rangos/${B.rango}`],
      ['PUT', `/plantillas/${B.plantilla}`, { nombre: 'X', tipoDocumento: 1 }],
      ['DELETE', `/plantillas/${B.plantilla}`],
      ['PUT', `/usuarios/${B.usuario}`, { nombre: 'X', email: 'x', rol: 'usuario', empresas: [A.empresa] }],
      ['DELETE', `/usuarios/${B.usuario}`],
      ['POST', '/usuarios', { nombre: 'X', email: 'intruso', rol: 'usuario', empresas: [B.empresa], password: '12345678' }],
      ['PATCH', `/empresas/${B.empresa}/solo-pruebas`, { soloPruebas: false }],
      ['PATCH', `/empresas/${B.empresa}/activa`, { activa: false }],
    ];
    for (const [metodo, ruta, body] of casos) {
      const r = await llamar(actor(), metodo, ruta, body);
      expect([400, 403, 404], `${metodo} ${ruta}`).toContain(r.status);
      sinDatosDeB(r.texto);
    }
  });

  it('cambiar un timbrado con el mismo número que B solo afecta a A', async () => {
    const r = await llamar(actor(), 'PATCH', `/timbrados/habilitados/${B.numeroTimbrado}/activo`, { activo: false });
    expect([200, 403], 'respuesta').toContain(r.status);
    await llamar(actor(), 'PATCH', `/timbrados/habilitados/${B.numeroTimbrado}/activo`, { activo: true });
  });
});

describe('resultado final', () => {
  it('la empresa B quedó exactamente igual', async () => {
    expect(await foto(B.empresa)).toBe(fotoB);
  });

  it('nada se envió a SIFEN', () => {
    expect(vi.mocked(soap.enviarDE)).not.toHaveBeenCalled();
    expect(vi.mocked(soap.enviarEvento)).not.toHaveBeenCalled();
  });

  it('el administrador de A no ve usuarios ni empresas de B', async () => {
    for (const ruta of ['/usuarios', '/empresas']) {
      const r = await llamar({ token: A.tokenAdmin }, 'GET', ruta);
      expect(r.status).toBe(200);
      sinDatosDeB(r.texto);
    }
  });
});
