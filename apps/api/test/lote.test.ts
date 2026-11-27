// Envío por lote (siRecepLoteDE / siConsLoteDE). SIFEN se simula: nada sale del equipo.
import { inflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACTURA, crearEmpresa, usarBaseTemporal } from './ayuda.js';

vi.mock('../src/sifen/soap.js', async (orig) => {
  const real = await orig<typeof import('../src/sifen/soap.js')>();
  return { ...real, enviarDE: vi.fn(), consultarDE: vi.fn(), enviarEvento: vi.fn(), consultarRUC: vi.fn(), enviarLoteDE: vi.fn(), consultarLote: vi.fn() };
});

const limpiar = usarBaseTemporal('lote');
const soap = await import('../src/sifen/soap.js');
const { prisma } = await import('../src/db.js');
const em = await import('../src/servicios/emision.js');
const enviarDE = vi.mocked(soap.enviarDE);
const enviarLoteDE = vi.mocked(soap.enviarLoteDE);
const consultarLote = vi.mocked(soap.consultarLote);
const consultarDE = vi.mocked(soap.consultarDE);

const SOLO_LOTE = { ok: false, estado: 'Rechazado', codigo: '1264', mensaje: 'RUC del emisor no está habilitado para utilizar este tipo de servicio', xml: '<r/>', httpStatus: 200 };
const LOTE_OK = { ok: true, codigo: '0300', mensaje: 'Lote recibido con éxito', protocoloLote: '123456789', xml: '<l/>', httpStatus: 200 };
const EN_PROCESO = { codigo: '0361', mensaje: 'Lote en procesamiento', resultados: [], xml: '<c/>', httpStatus: 200 };
const concluido = (cdc: string, estado = 'Aprobado', codigo = '0260') => ({
  codigo: '0362', mensaje: 'Procesamiento de lote concluido', xml: '<c/>', httpStatus: 200,
  resultados: [{ cdc, estado, codigo, mensaje: estado === 'Aprobado' ? 'Autorización del DE satisfactoria' : 'Rechazo', protocolo: estado === 'Aprobado' ? '999' : undefined }],
});

let empresaId = '';
const emitir = () => em.emitirFactura(empresaId, em.facturaSchema.parse({ ...FACTURA }));

beforeAll(async () => {
  empresaId = (await crearEmpresa('80000007', 'LOTE PRUEBA S.A.')).id;
  em.esperasLote.ms = [0];
});
afterAll(async () => {
  await prisma.$disconnect();
  limpiar();
});
beforeEach(() => {
  for (const f of [enviarDE, enviarLoteDE, consultarLote, consultarDE]) f.mockReset();
});

describe('zip del lote', () => {
  it('es un ZIP válido con lote.xml', () => {
    const z = soap.zipUnArchivo('lote.xml', Buffer.from('<rLoteDE>ñ</rLoteDE>'));
    expect(z.readUInt32LE(0)).toBe(0x04034b50);
    const largoNombre = z.readUInt16LE(26);
    expect(z.subarray(30, 30 + largoNombre).toString()).toBe('lote.xml');
    const comprimido = z.readUInt32LE(18);
    expect(inflateRawSync(z.subarray(30 + largoNombre, 30 + largoNombre + comprimido)).toString()).toBe('<rLoteDE>ñ</rLoteDE>');
    expect(z.readUInt32LE(z.length - 22)).toBe(0x06054b50);
  });
});

describe('envío por lote', () => {
  it('1264 en el envío sincrónico: pasa a lote, lo recuerda y queda aprobado', async () => {
    const d = await emitir();
    enviarDE.mockResolvedValue(SOLO_LOTE);
    enviarLoteDE.mockResolvedValue(LOTE_OK);
    consultarLote.mockResolvedValue(concluido(d.cdc));
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('aprobado');
    expect(r.protocolo).toBe('999');
    expect(r.loteProtocolo).toBe('123456789');
    expect(enviarLoteDE.mock.calls[0][1]).toEqual([d.xmlFirmado]);
    expect((await prisma.empresa.findUniqueOrThrow({ where: { id: empresaId } })).envioLote).toBe(true);
  });

  it('con envío por lote activo ya no usa el sincrónico; en proceso queda "en_lote"', async () => {
    const d = await emitir();
    enviarLoteDE.mockResolvedValue(LOTE_OK);
    consultarLote.mockResolvedValue(EN_PROCESO);
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(enviarDE).not.toHaveBeenCalled();
    expect(r.estado).toBe('en_lote');
    expect(r.mensajeRespuesta).toMatch(/lote N° 123456789/);

    // "Enviar" otra vez solo consulta el lote: no reenvía
    consultarLote.mockResolvedValue(concluido(d.cdc));
    const r2 = await em.enviarDocumento(empresaId, d.id);
    expect(enviarLoteDE).toHaveBeenCalledTimes(1);
    expect(r2.estado).toBe('aprobado');
  });

  it('la revisión periódica resuelve los lotes pendientes (rechazo con su código)', async () => {
    const d = await emitir();
    enviarLoteDE.mockResolvedValue(LOTE_OK);
    consultarLote.mockResolvedValue(EN_PROCESO);
    expect((await em.enviarDocumento(empresaId, d.id)).estado).toBe('en_lote');
    consultarLote.mockResolvedValue(concluido(d.cdc, 'Rechazado', '1309'));
    await em.revisarLotesPendientes();
    const f = await prisma.documento.findUniqueOrThrow({ where: { id: d.id } });
    expect(f.estado).toBe('rechazado');
    expect(f.codigoRespuesta).toBe('1309');
  });

  it('lote no encontrado: decide por la consulta del CDC', async () => {
    const d = await emitir();
    enviarLoteDE.mockResolvedValue(LOTE_OK);
    consultarLote.mockResolvedValue({ ...EN_PROCESO, codigo: '0364', mensaje: 'Consulta extemporánea' });
    consultarDE.mockResolvedValue({ ok: false, codigo: '0420', mensaje: 'no existe', xml: '', httpStatus: 200 });
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('rechazado');
    expect(r.mensajeRespuesta).toMatch(/no procesó el lote/);
  });

  it('lote no recibido por SIFEN: rechazado con el motivo; sin conexión: error de envío', async () => {
    const d = await emitir();
    enviarLoteDE.mockResolvedValue({ ...LOTE_OK, ok: false, codigo: '0301', mensaje: 'Lote no encolado', protocoloLote: '0' });
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('rechazado');
    expect(r.mensajeRespuesta).toMatch(/Lote no recibido: Lote no encolado/);
    enviarLoteDE.mockRejectedValue(new Error('Tiempo de espera agotado'));
    consultarDE.mockResolvedValue({ ok: false, codigo: '0420', mensaje: 'no existe', xml: '', httpStatus: 200 });
    expect((await em.enviarDocumento(empresaId, d.id)).estado).toBe('error_envio');
  });

  it('un documento en lote no se puede corregir', async () => {
    const d = await emitir();
    enviarLoteDE.mockResolvedValue(LOTE_OK);
    consultarLote.mockResolvedValue(EN_PROCESO);
    await em.enviarDocumento(empresaId, d.id);
    await expect(em.regenerarDocumento(empresaId, d.id)).rejects.toThrow(/Solo se pueden corregir/);
  });
});
