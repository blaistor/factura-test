// Conservación de XML: historial de transmisiones y exportación en ZIP. SIFEN se simula: nada sale del equipo.
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACTURA, crearEmpresa, usarBaseTemporal } from './ayuda.js';

vi.mock('../src/sifen/soap.js', async (orig) => {
  const real = await orig<typeof import('../src/sifen/soap.js')>();
  return { ...real, enviarDE: vi.fn(), consultarDE: vi.fn(), enviarEvento: vi.fn(), consultarRUC: vi.fn(), enviarLoteDE: vi.fn(), consultarLote: vi.fn() };
});

const limpiar = usarBaseTemporal('conservacion');
const soap = await import('../src/sifen/soap.js');
const { prisma } = await import('../src/db.js');
const em = await import('../src/servicios/emision.js');
const inu = await import('../src/servicios/inutilizacion.js');
const exp = await import('../src/servicios/exportacion.js');
const enviarDE = vi.mocked(soap.enviarDE);
const consultarDE = vi.mocked(soap.consultarDE);
const enviarEvento = vi.mocked(soap.enviarEvento);
const enviarLoteDE = vi.mocked(soap.enviarLoteDE);
const consultarLote = vi.mocked(soap.consultarLote);

const RECHAZADO = { ok: false, estado: 'Rechazado', codigo: '1306', mensaje: 'RUC del receptor no existe', xml: '<respuesta>rechazo</respuesta>', httpStatus: 200 };
const APROBADO = { ok: true, estado: 'Aprobado', codigo: '0260', mensaje: 'Aprobado', protocolo: '1', xml: '<respuesta>aprobado</respuesta>', httpStatus: 200 };
const NO_EXISTE = { ok: false, codigo: '0420', mensaje: 'no existe', xml: '', httpStatus: 200 };

/** Lee un ZIP (sin dependencias) y devuelve { nombre: contenido }. */
function leerZip(z: Buffer): Record<string, string> {
  const fin = z.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const total = z.readUInt16LE(fin + 10);
  let p = z.readUInt32LE(fin + 16);
  const r: Record<string, string> = {};
  for (let i = 0; i < total; i++) {
    expect(z.readUInt32LE(p)).toBe(0x02014b50);
    const comprimido = z.readUInt32LE(p + 20);
    const largoNombre = z.readUInt16LE(p + 28);
    const extra = z.readUInt16LE(p + 30) + z.readUInt16LE(p + 32);
    const local = z.readUInt32LE(p + 42);
    const nombre = z.subarray(p + 46, p + 46 + largoNombre).toString('utf8');
    expect(z.readUInt32LE(local)).toBe(0x04034b50);
    const inicio = local + 30 + z.readUInt16LE(local + 26) + z.readUInt16LE(local + 28);
    r[nombre] = inflateRawSync(z.subarray(inicio, inicio + comprimido)).toString('utf8');
    p += 46 + largoNombre + extra;
  }
  return r;
}

let empresaId = '';
let otraId = '';
const emitir = (id = empresaId) => em.emitirFactura(id, em.facturaSchema.parse({ ...FACTURA }));
const hoyPy = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

beforeAll(async () => {
  empresaId = (await crearEmpresa('80000008', 'CONSERVA S.A.')).id;
  otraId = (await crearEmpresa('80000009', 'OTRA S.A.')).id;
  em.esperasLote.ms = [0];
});
afterAll(async () => {
  await prisma.$disconnect();
  limpiar();
});
beforeEach(() => {
  for (const f of [enviarDE, consultarDE, enviarEvento, enviarLoteDE, consultarLote]) f.mockReset();
});

describe('ZIP de varios archivos', () => {
  it('se lee con un lector estándar, con carpetas y acentos', () => {
    const z = soap.zipArchivos([
      { nombre: 'a.xml', contenido: '<a/>' },
      { nombre: 'carpeta/ñandutí.xml', contenido: Buffer.from('<b>ñ</b>') },
      { nombre: 'vacío.txt', contenido: '' },
    ]);
    expect(leerZip(z)).toEqual({ 'a.xml': '<a/>', 'carpeta/ñandutí.xml': '<b>ñ</b>', 'vacío.txt': '' });
  });
});

describe('historial de transmisiones', () => {
  it('rechazado → corregir y reenviar: conserva los dos XML transmitidos y las dos respuestas', async () => {
    const d = await emitir();
    enviarDE.mockResolvedValueOnce(RECHAZADO);
    expect((await em.enviarDocumento(empresaId, d.id)).estado).toBe('rechazado');
    await em.regenerarDocumento(empresaId, d.id, { receptor: { ...FACTURA.receptor, razonSocial: 'Juan Pérez Corregido' } as never });
    const corregido = await prisma.documento.findUniqueOrThrow({ where: { id: d.id } });
    expect(corregido.xmlFirmado).not.toBe(d.xmlFirmado);
    enviarDE.mockResolvedValueOnce(APROBADO);
    consultarDE.mockResolvedValue(NO_EXISTE);
    expect((await em.enviarDocumento(empresaId, d.id)).estado).toBe('aprobado');

    const t = await prisma.transmisionSifen.findMany({ where: { documentoId: d.id }, orderBy: { createdAt: 'asc' } });
    expect(t.map((x) => [x.tipo, x.estado, x.codigo])).toEqual([['sincronico', 'Rechazado', '1306'], ['sincronico', 'Aprobado', '0260']]);
    expect(t[0].xmlEnviado).toBe(d.xmlFirmado); // el XML rechazado sigue guardado aunque el documento se corrigió
    expect(t[0].respuesta).toBe(RECHAZADO.xml);
    expect(t[1].xmlEnviado).toBe(corregido.xmlFirmado);
  });

  it('corte de conexión: queda la transmisión con el error y sin respuesta', async () => {
    const d = await emitir();
    enviarDE.mockRejectedValueOnce(new Error('Tiempo de espera agotado'));
    expect((await em.enviarDocumento(empresaId, d.id)).estado).toBe('error_envio');
    const [t] = await prisma.transmisionSifen.findMany({ where: { documentoId: d.id } });
    expect(t).toMatchObject({ tipo: 'sincronico', estado: 'error', mensaje: 'Tiempo de espera agotado', respuesta: null, xmlEnviado: d.xmlFirmado });
  });

  it('1264 y lote: guarda el envío sincrónico, el lote y la consulta con resultado (no las "en proceso")', async () => {
    const d = await emitir();
    enviarDE.mockResolvedValueOnce({ ...RECHAZADO, codigo: '1264', mensaje: 'RUC no habilitado' });
    enviarLoteDE.mockResolvedValueOnce({ ok: true, codigo: '0300', mensaje: 'Lote recibido', protocoloLote: '777', xml: '<lote/>', httpStatus: 200 });
    consultarLote.mockResolvedValueOnce({ codigo: '0361', mensaje: 'En proceso', resultados: [], xml: '<proceso/>', httpStatus: 200 });
    expect((await em.enviarDocumento(empresaId, d.id)).estado).toBe('en_lote');
    consultarLote.mockResolvedValueOnce({
      codigo: '0362', mensaje: 'Concluido', xml: '<concluido/>', httpStatus: 200,
      resultados: [{ cdc: d.cdc, estado: 'Aprobado', codigo: '0260', mensaje: 'Aprobado', protocolo: '9' }],
    });
    await em.revisarLotesPendientes();
    const t = await prisma.transmisionSifen.findMany({ where: { documentoId: d.id }, orderBy: { createdAt: 'asc' } });
    expect(t.map((x) => [x.tipo, x.codigo, x.loteProtocolo])).toEqual([
      ['sincronico', '1264', null],
      ['lote', '0300', '777'],
      ['consulta_lote', '0260', '777'],
    ]);
    expect(t[1].xmlEnviado).toBe(d.xmlFirmado);
    expect(t[2].respuesta).toBe('<concluido/>');
    await prisma.empresa.update({ where: { id: empresaId }, data: { envioLote: false } });
  });
});

describe('exportación de XML', () => {
  it('ZIP del período con documentos, transmisiones, cancelaciones, inutilizaciones e índice', async () => {
    const d = await emitir();
    enviarDE.mockResolvedValueOnce(RECHAZADO).mockResolvedValueOnce(APROBADO);
    consultarDE.mockResolvedValue(NO_EXISTE);
    await em.enviarDocumento(empresaId, d.id);
    await em.enviarDocumento(empresaId, d.id);
    enviarEvento.mockResolvedValue({ ok: true, estado: 'Aprobado', codigo: '0600', mensaje: 'Evento registrado', xml: '<evento-ok/>', httpStatus: 200 });
    await em.cancelarDocumento(empresaId, d.id, 'Error en el precio del servicio');
    await inu.inutilizar(empresaId, inu.inutilizacionSchema.parse({ timbradoId: d.timbradoId, desde: 9000, hasta: 9001, motivo: 'Numeros salteados' }), 'prueba');
    const ajeno = await emitir(otraId);

    const r = await exp.exportarXml(empresaId, exp.exportacionSchema.parse({ desde: hoyPy(), hasta: hoyPy() }));
    expect(r.nombre).toMatch(/^XML_80000008-\d_\d{4}-\d{2}-\d{2}_a_\d{4}-\d{2}-\d{2}\.zip$/);
    const z = leerZip(r.zip);
    const nombres = Object.keys(z);
    const base = `Factura_${d.numeroCompleto}_${d.cdc}`;
    expect(z[`documentos/${base}.xml`]).toBe(d.xmlFirmado);
    expect(z[`documentos/${base}_respuesta.xml`]).toBe(APROBADO.xml);
    const trans = nombres.filter((n) => n.startsWith(`transmisiones/${base}/`)).sort();
    expect(trans).toEqual([
      expect.stringMatching(/\/001_\d{4}-\d{2}-\d{2}T\d{6}_sincronico_1306_enviado\.xml$/),
      expect.stringMatching(/\/001_.*_sincronico_1306_respuesta\.xml$/),
      expect.stringMatching(/\/002_.*_sincronico_0260_enviado\.xml$/),
      expect.stringMatching(/\/002_.*_sincronico_0260_respuesta\.xml$/),
    ]);
    expect(z[trans[1]]).toBe(RECHAZADO.xml);
    const cancel = nombres.filter((n) => n.startsWith(`eventos/cancelacion_${d.numeroCompleto}_${d.cdc}_`));
    expect(cancel).toHaveLength(2);
    expect(z[cancel.find((n) => n.endsWith('_respuesta.xml'))!]).toBe('<evento-ok/>');
    const inut = nombres.filter((n) => n.startsWith('inutilizaciones/Inutilizacion_Factura_001-001_0009000-0009001_'));
    expect(inut).toHaveLength(2);
    expect(z['indice.csv']).toContain(`documentos/${base}.xml;documento (XML vigente);${d.numeroCompleto};${d.cdc}`);
    // Otra empresa: no aparece
    expect(nombres.some((n) => n.includes(ajeno.cdc))).toBe(false);
  });

  it('período sin documentos, fuera de rango y validaciones', async () => {
    const z = leerZip((await exp.exportarXml(empresaId, exp.exportacionSchema.parse({ desde: '2020-01-01', hasta: '2020-01-31' }))).zip);
    expect(Object.keys(z)).toEqual(['indice.csv']);
    await expect(exp.exportarXml(empresaId, exp.exportacionSchema.parse({ desde: '2024-01-01', hasta: '2025-12-31' }))).rejects.toThrow(/366 días/);
    expect(() => exp.exportacionSchema.parse({ desde: '2026-02-01', hasta: '2026-01-01' })).toThrow(/posterior/);
    expect(() => exp.exportacionSchema.parse({ desde: '01/01/2026', hasta: '2026-01-01' })).toThrow(/Fecha inválida/);
  });
});
