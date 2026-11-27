// Envío del KuDE por correo. SIFEN y el servidor SMTP se simulan: nada sale del equipo.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACTURA, crearEmpresa, usarBaseTemporal } from './ayuda.js';

const sendMail = vi.fn();
const createTransport = vi.fn(() => ({ sendMail }));
vi.mock('nodemailer', () => ({ default: { createTransport } }));
vi.mock('../src/sifen/soap.js', () => ({ enviarDE: vi.fn(), consultarDE: vi.fn(), enviarEvento: vi.fn(), consultarRUC: vi.fn() }));

const limpiar = usarBaseTemporal('correo');
const soap = await import('../src/sifen/soap.js');
const { prisma } = await import('../src/db.js');
const em = await import('../src/servicios/emision.js');
const correo = await import('../src/servicios/correo.js');
const enviarDE = vi.mocked(soap.enviarDE);
const APROBADO = { ok: true, estado: 'Aprobado', codigo: '0260', mensaje: 'Autorización del DE satisfactoria', protocolo: '1', xml: '<r/>', httpStatus: 200 };

let empresaId = '';
const CLIENTE = { ...FACTURA.receptor, email: 'cliente@ejemplo.test' };
const emitirYEnviar = (extra: Record<string, unknown> = {}) =>
  em.emitirFactura(empresaId, em.facturaSchema.parse({ ...FACTURA, receptor: CLIENTE, enviar: true, ...extra }));
const CONFIG = { host: 'smtp.ejemplo.test', puerto: 587, usuario: 'facturas@empresa.test', password: 'secreta', remitente: 'facturas@empresa.test', remitenteNombre: 'Facturación' };

beforeAll(async () => {
  empresaId = (await crearEmpresa('80000005', 'CORREO PRUEBA S.A.')).id;
});
afterAll(async () => {
  await prisma.$disconnect();
  limpiar();
});
beforeEach(() => {
  sendMail.mockReset().mockResolvedValue({ messageId: '1' });
  createTransport.mockClear();
  enviarDE.mockReset().mockResolvedValue(APROBADO);
});

describe('configuración SMTP', () => {
  it('guarda la contraseña cifrada y nunca la devuelve', async () => {
    const c = await correo.guardarConfigCorreo(empresaId, CONFIG);
    expect(c).toMatchObject({ host: 'smtp.ejemplo.test', tienePassword: true });
    expect(JSON.stringify(c)).not.toContain('secreta');
    const enBase = await prisma.configCorreo.findUniqueOrThrow({ where: { empresaId } });
    expect(enBase.passwordCifrado).not.toContain('secreta');
    // Sin "password" no se cambia
    await correo.guardarConfigCorreo(empresaId, { ...CONFIG, password: undefined, puerto: 465, seguro: true });
    expect((await prisma.configCorreo.findUniqueOrThrow({ where: { empresaId } })).passwordCifrado).toBe(enBase.passwordCifrado);
    // La contraseña no queda en la copia del emisor de los documentos
    const d = await emitirYEnviar({ notificarMail: false });
    expect(d.datosJson ?? '').not.toContain('passwordCifrado');
    await correo.guardarConfigCorreo(empresaId, { ...CONFIG, password: undefined });
  });
  it('valida correos', () => {
    expect(() => correo.configCorreoSchema.parse({ ...CONFIG, remitente: 'no-es-correo' })).toThrow(/remitente/);
  });
  it('correo de prueba', async () => {
    await correo.correoDePrueba(empresaId, 'yo@empresa.test');
    expect(createTransport).toHaveBeenCalledWith(expect.objectContaining({ host: 'smtp.ejemplo.test', port: 587, auth: { user: 'facturas@empresa.test', pass: 'secreta' } }));
    expect(sendMail.mock.calls[0][0]).toMatchObject({ to: 'yo@empresa.test' });
    sendMail.mockRejectedValueOnce(Object.assign(new Error('535 auth'), { code: 'EAUTH' }));
    await expect(correo.correoDePrueba(empresaId, 'yo@empresa.test')).rejects.toThrow(/usuario o contraseña/);
  });
});

describe('envío al aprobarse', () => {
  it('notificarMail true: envía KuDE (PDF) y XML al correo del cliente', async () => {
    const d = await emitirYEnviar({ notificarMail: true });
    expect(d.estado).toBe('aprobado');
    expect(d.correoEstado).toBe('enviado');
    expect(d.correoPara).toBe('cliente@ejemplo.test');
    const m = sendMail.mock.calls[0][0];
    expect(m.to).toEqual(['cliente@ejemplo.test']);
    expect(m.from).toEqual({ name: 'Facturación', address: 'facturas@empresa.test' });
    expect(m.subject).toBe(`[PRUEBA - sin validez fiscal] Factura electrónica N° ${d.numeroCompleto} - CORREO PRUEBA S.A.`);
    expect(m.attachments.map((a: { filename: string }) => a.filename)).toEqual([`Factura-${d.numeroCompleto}.pdf`, `Factura-${d.numeroCompleto}.xml`]);
    expect(m.attachments[0].content.subarray(0, 4).toString()).toBe('%PDF');
    expect(m.text).toContain(d.qrUrl);
  });
  it('sin notificarMail y sin envío automático: no envía', async () => {
    const d = await emitirYEnviar();
    expect(d.correoEstado).toBeNull();
    expect(sendMail).not.toHaveBeenCalled();
  });
  it('envío automático de la empresa; notificarMail false lo evita', async () => {
    await correo.guardarConfigCorreo(empresaId, { ...CONFIG, password: undefined, envioAutomatico: true });
    expect((await emitirYEnviar()).correoEstado).toBe('enviado');
    expect((await emitirYEnviar({ notificarMail: false })).correoEstado).toBeNull();
    expect(sendMail).toHaveBeenCalledTimes(1);
    await correo.guardarConfigCorreo(empresaId, { ...CONFIG, password: undefined, envioAutomatico: false });
  });
  it('rechazado por SIFEN: no envía', async () => {
    enviarDE.mockResolvedValue({ ...APROBADO, ok: false, estado: 'Rechazado', codigo: '1309' });
    const d = await emitirYEnviar({ notificarMail: true });
    expect(d.estado).toBe('rechazado');
    expect(sendMail).not.toHaveBeenCalled();
  });
  it('falla del SMTP: el documento queda aprobado y el error anotado', async () => {
    sendMail.mockRejectedValue(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
    const d = await emitirYEnviar({ notificarMail: true });
    expect(d.estado).toBe('aprobado');
    expect(d.correoEstado).toBe('error');
    expect(d.correoMensaje).toMatch(/no se pudo conectar/);
  });
  it('cliente sin correo: queda "sin_correo"', async () => {
    const d = await emitirYEnviar({ notificarMail: true, receptor: FACTURA.receptor });
    expect(d.correoEstado).toBe('sin_correo');
    expect(sendMail).not.toHaveBeenCalled();
  });
});

describe('envío manual', () => {
  it('reenvía a otros destinatarios; solo documentos aprobados', async () => {
    const d = await emitirYEnviar();
    const r = await correo.enviarCorreoDocumento(empresaId, d.id, ['a@x.test', 'b@x.test']);
    expect(r.correoEstado).toBe('enviado');
    expect(sendMail.mock.calls[0][0].to).toEqual(['a@x.test', 'b@x.test']);
    await expect(correo.enviarCorreoDocumento(empresaId, d.id, ['no-es-correo'])).rejects.toThrow(/Correo inválido/);
    const g = await em.emitirFactura(empresaId, em.facturaSchema.parse({ ...FACTURA, receptor: CLIENTE }));
    await expect(correo.enviarCorreoDocumento(empresaId, g.id)).rejects.toThrow(/aprobados/);
  });
  it('documento de otra empresa: 404', async () => {
    const otra = await crearEmpresa('80000006', 'OTRA S.A.');
    const d = await emitirYEnviar();
    await expect(correo.enviarCorreoDocumento(otra.id, d.id)).rejects.toThrow(/no encontrado/);
  });
});
