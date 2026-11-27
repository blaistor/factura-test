// Envío a SIFEN ante errores de comunicación: reintentos, verificación por CDC y numeración.
// SIFEN se simula (vi.mock): ningún documento sale del equipo.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACTURA, crearEmpresa, usarBaseTemporal } from './ayuda.js';

vi.mock('../src/sifen/soap.js', () => ({ enviarDE: vi.fn(), consultarDE: vi.fn(), enviarEvento: vi.fn(), consultarRUC: vi.fn() }));

const limpiar = usarBaseTemporal('envio');
const soap = await import('../src/sifen/soap.js');
const { prisma } = await import('../src/db.js');
const em = await import('../src/servicios/emision.js');
const enviarDE = vi.mocked(soap.enviarDE);
const consultarDE = vi.mocked(soap.consultarDE);

const resp = (o: Partial<Awaited<ReturnType<typeof soap.enviarDE>>>) => ({ ok: false, xml: '<r/>', httpStatus: 200, ...o });
const APROBADO = resp({ ok: true, estado: 'Aprobado', codigo: '0260', mensaje: 'Autorización del DE satisfactoria', protocolo: '123' });
const DUPLICADO = resp({ estado: 'Rechazado', codigo: '1001', mensaje: 'CDC duplicado' });
const ENCONTRADO = resp({ ok: true, codigo: '0422', mensaje: 'CDC encontrado', xml: '<x><dProtAut>987654</dProtAut></x>' });
const INEXISTENTE = resp({ codigo: '0420', mensaje: 'Documento No Existe en SIFEN o ha sido Rechazado' });
const CORTE = () => Promise.reject(new Error('Tiempo de espera agotado al conectar con SIFEN'));

let empresaId = '';
let timbradoId = '';
const nueva = () => em.emitirFactura(empresaId, { ...FACTURA, tipoTransaccion: 1, condicion: 1, moneda: 'PYG' } as never);

beforeAll(async () => {
  const e = await crearEmpresa('80000001', 'EMPRESA ENVIO S.A.');
  empresaId = e.id;
  timbradoId = e.timbrados[0].id;
});
afterAll(async () => {
  await prisma.$disconnect();
  limpiar();
});
beforeEach(() => {
  enviarDE.mockReset();
  consultarDE.mockReset();
});

describe('envío con errores de comunicación', () => {
  it('primer envío aprobado: no consulta antes', async () => {
    const d = await nueva();
    enviarDE.mockResolvedValueOnce(APROBADO);
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('aprobado');
    expect(consultarDE).not.toHaveBeenCalled();
  });

  it('corte de conexión: queda "error de envío" con el mismo CDC', async () => {
    const d = await nueva();
    enviarDE.mockImplementationOnce(CORTE);
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('error_envio');
    expect(r.cdc).toBe(d.cdc);
    expect(r.numero).toBe(d.numero);
  });

  it('reintento tras un corte, pero SIFEN ya lo había aprobado: lo marca aprobado SIN reenviar', async () => {
    const d = await nueva();
    enviarDE.mockImplementationOnce(CORTE);
    await em.enviarDocumento(empresaId, d.id);
    consultarDE.mockResolvedValueOnce(ENCONTRADO);
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('aprobado');
    expect(r.protocolo).toBe('987654');
    expect(enviarDE).toHaveBeenCalledTimes(1); // solo el envío original
    expect(r.cdc).toBe(d.cdc);
  });

  it('reintento tras un corte y SIFEN no lo tiene: reenvía el MISMO XML firmado', async () => {
    const d = await nueva();
    enviarDE.mockImplementationOnce(CORTE);
    await em.enviarDocumento(empresaId, d.id);
    consultarDE.mockResolvedValueOnce(INEXISTENTE);
    enviarDE.mockResolvedValueOnce(APROBADO);
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('aprobado');
    expect(enviarDE.mock.calls[1][1]).toBe(enviarDE.mock.calls[0][1]);
  });

  it('reintento sin poder verificar (SIFEN sigue caído): NO reenvía', async () => {
    const d = await nueva();
    enviarDE.mockImplementationOnce(CORTE);
    await em.enviarDocumento(empresaId, d.id);
    consultarDE.mockImplementationOnce(CORTE);
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('error_envio');
    expect(r.mensajeRespuesta).toMatch(/No se reenvió/);
    expect(enviarDE).toHaveBeenCalledTimes(1);
  });

  it('SIFEN responde "CDC duplicado" (1001): consulta y lo marca aprobado, no rechazado', async () => {
    const d = await nueva();
    enviarDE.mockResolvedValueOnce(DUPLICADO);
    consultarDE.mockResolvedValueOnce(ENCONTRADO);
    const r = await em.enviarDocumento(empresaId, d.id);
    expect(r.estado).toBe('aprobado');
  });

  it('dos envíos simultáneos del mismo documento: uno solo llega a SIFEN', async () => {
    const d = await nueva();
    enviarDE.mockImplementation(() => new Promise((ok) => setTimeout(() => ok(APROBADO), 150)));
    const res = await Promise.allSettled([em.enviarDocumento(empresaId, d.id), em.enviarDocumento(empresaId, d.id)]);
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(res.filter((x) => x.status === 'rejected')).toHaveLength(1);
    expect(enviarDE).toHaveBeenCalledTimes(1);
    expect((await prisma.documento.findUniqueOrThrow({ where: { id: d.id } })).estado).toBe('aprobado');
  });

  it('un documento aprobado no se reenvía', async () => {
    const d = await nueva();
    enviarDE.mockResolvedValueOnce(APROBADO);
    await em.enviarDocumento(empresaId, d.id);
    await expect(em.enviarDocumento(empresaId, d.id)).rejects.toThrow(/ya está aprobado/);
  });
});

describe('corregir y reenviar después de un corte', () => {
  it('si SIFEN ya lo aprobó, no regenera el XML (queda aprobado, sin cambios)', async () => {
    const d = await nueva();
    enviarDE.mockImplementationOnce(CORTE);
    await em.enviarDocumento(empresaId, d.id);
    consultarDE.mockResolvedValueOnce(ENCONTRADO);
    const otro = { ...FACTURA.receptor, numeroDocumento: '7654321', razonSocial: 'Otro Cliente' };
    await expect(em.regenerarDocumento(empresaId, d.id, { receptor: otro as never })).rejects.toThrow(/ya tenía este documento aprobado/);
    const final = await prisma.documento.findUniqueOrThrow({ where: { id: d.id } });
    expect(final.estado).toBe('aprobado');
    expect(final.xmlFirmado).toBe(d.xmlFirmado);
    expect(final.receptorNombre).toBe('Juan Pérez');
  });

  it('si no se puede verificar, no corrige', async () => {
    const d = await nueva();
    enviarDE.mockImplementationOnce(CORTE);
    await em.enviarDocumento(empresaId, d.id);
    consultarDE.mockImplementationOnce(CORTE);
    await expect(em.regenerarDocumento(empresaId, d.id)).rejects.toThrow(/no se pudo verificar/);
    expect((await prisma.documento.findUniqueOrThrow({ where: { id: d.id } })).xmlFirmado).toBe(d.xmlFirmado);
  });

  it('si SIFEN no lo tiene, regenera conservando número y CDC', async () => {
    const d = await nueva();
    enviarDE.mockImplementationOnce(CORTE);
    await em.enviarDocumento(empresaId, d.id);
    consultarDE.mockResolvedValueOnce(INEXISTENTE);
    const r = await em.regenerarDocumento(empresaId, d.id);
    expect(r.estado).toBe('generado');
    expect(r.cdc).toBe(d.cdc);
    expect(r.numero).toBe(d.numero);
  });

  it('un rechazado (SIFEN no lo registra) se corrige sin consultar', async () => {
    const d = await nueva();
    enviarDE.mockResolvedValueOnce(resp({ estado: 'Rechazado', codigo: '1306', mensaje: 'RUC inexistente' }));
    await em.enviarDocumento(empresaId, d.id);
    const r = await em.regenerarDocumento(empresaId, d.id);
    expect(r.cdc).toBe(d.cdc);
    expect(consultarDE).not.toHaveBeenCalled();
  });
});

describe('numeración', () => {
  it('emisiones simultáneas: números correlativos sin repetir', async () => {
    const docs = await Promise.all(Array.from({ length: 6 }, () => nueva()));
    const nums = docs.map((d) => d.numero).sort((a, b) => a - b);
    expect(new Set(nums).size).toBe(6);
    expect(nums[5] - nums[0]).toBe(5);
  });

  it('nunca pasa del final del rango, aunque se emita a la vez', async () => {
    const t = await prisma.timbrado.findUniqueOrThrow({ where: { id: timbradoId } });
    await prisma.timbrado.update({ where: { id: timbradoId }, data: { rangoHasta: t.ultimoNumero + 2 } });
    const res = await Promise.allSettled(Array.from({ length: 5 }, () => nueva()));
    expect(res.filter((x) => x.status === 'fulfilled')).toHaveLength(2);
    const fin = await prisma.timbrado.findUniqueOrThrow({ where: { id: timbradoId } });
    expect(fin.ultimoNumero).toBe(t.ultimoNumero + 2);
    await prisma.timbrado.update({ where: { id: timbradoId }, data: { rangoHasta: 9999999 } });
  });

  it('si la emisión falla después de tomar el número, el número se devuelve (sin saltos)', async () => {
    const antes = (await prisma.timbrado.findUniqueOrThrow({ where: { id: timbradoId } })).ultimoNumero;
    await expect(em.conDevolucion(timbradoId, await em.tomarNumero(timbradoId), async () => { throw new Error('falla de firma'); })).rejects.toThrow('falla de firma');
    expect((await prisma.timbrado.findUniqueOrThrow({ where: { id: timbradoId } })).ultimoNumero).toBe(antes);
    const d = await nueva();
    expect(d.numero).toBe(antes + 1);
  });
});
