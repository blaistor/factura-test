// Casos de TRAX S.A. / Shopping Mapy (142.122 documentos reales): notas de crédito sobre facturas
// que no están en KuatiaHub (por CDC o impresas), caracteres de control e inutilización de números.
// SIFEN se simula (vi.mock): ningún documento ni evento sale del equipo.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FACTURA, crearEmpresa, usarBaseTemporal } from './ayuda.js';

vi.mock('../src/sifen/soap.js', () => ({ enviarDE: vi.fn(), consultarDE: vi.fn(), enviarEvento: vi.fn(), consultarRUC: vi.fn() }));

const limpiar = usarBaseTemporal('trax');
const soap = await import('../src/sifen/soap.js');
const { prisma } = await import('../src/db.js');
const em = await import('../src/servicios/emision.js');
const nc = await import('../src/servicios/notaCredito.js');
const inu = await import('../src/servicios/inutilizacion.js');
const { generarCDC } = await import('../src/sifen/cdc.js');
const { textoSifen } = await import('../src/sifen/xml.js');
const { generarKude, DISENO_POR_DEFECTO } = await import('../src/servicios/kude.js');
const enviarEvento = vi.mocked(soap.enviarEvento);

const RUC = '80000004';
let empresaId = '';
let dv = 0;
const tag = (xml: string, t: string) => [...xml.matchAll(new RegExp(`<${t}>([^<]*)</${t}>`, 'g'))].map((m) => m[1]);
const factura = (extra: Record<string, unknown> = {}) =>
  em.emitirFactura(empresaId, em.facturaSchema.parse({ ...FACTURA, tipoTransaccion: 1, condicion: 1, moneda: 'PYG', ...extra }));
const notaCredito = (body: Record<string, unknown>) => nc.emitirNotaCredito(empresaId, nc.notaCreditoSchema.parse(body));
const cdcExterno = (numero: number, ruc = RUC) =>
  generarCDC({ tipoDocumento: 1, ruc, dv: 0, establecimiento: '001', puntoExpedicion: '081', numero, tipoContribuyente: 2, fechaEmision: new Date('2026-10-15T12:00:00Z'), codigoSeguridad: '123456789' });

const RECEPTOR_BRA = { contribuyente: false, tipoOperacion: 4, tipoDocIdentidad: 3, numeroDocumento: 'FZ123456', razonSocial: 'JOAO DA SILVA', pais: 'BRA', direccion: 'Rua 1' };
const ITEMS = [{ codigo: '7891', descripcion: 'PERFUME 100ML', cantidad: 1, precioUnitario: 45.5, tasaIva: 10 }];

beforeAll(async () => {
  const e = await crearEmpresa(RUC, 'TRAX PRUEBA S.A.');
  empresaId = e.id;
  dv = e.dv;
  // Rangos de notas de crédito: caja 001-001 y caja 001-005
  for (const puntoExpedicion of ['001', '005'])
    await prisma.timbrado.create({ data: { empresaId, numero: '12345678', fechaInicio: new Date('2026-01-01T12:00:00Z'), tipoDocumento: 5, establecimiento: '001', puntoExpedicion } });
});
afterAll(async () => {
  await prisma.$disconnect();
  limpiar();
});
beforeEach(() => enviarDE_reset());
function enviarDE_reset() {
  enviarEvento.mockReset();
}

describe('nota de crédito sobre factura que no está en KuatiaHub (cdcAsociado)', () => {
  it('usa el CDC en gCamDEAsoc, con receptor, ítems, USD, caja y número del ERP', async () => {
    const cdc = cdcExterno(1500);
    const d = await notaCredito({
      cdcAsociado: cdc, motivo: 2, receptor: RECEPTOR_BRA, items: ITEMS, moneda: 'USD', tipoCambio: 7300,
      establecimiento: '001', puntoExpedicion: '005', numero: 950,
    });
    expect(d.numeroCompleto).toBe('001-005-0000950');
    expect(d.documentoOrigenId).toBeNull();
    expect(d.moneda).toBe('USD');
    const x = d.xmlFirmado;
    expect(x).toContain(`<gCamDEAsoc><iTipDocAso>1</iTipDocAso><dDesTipDocAso>Electrónico</dDesTipDocAso><dCdCDERef>${cdc}</dCdCDERef></gCamDEAsoc>`);
    expect(tag(x, 'iTiDE')).toEqual(['5']);
    expect(tag(x, 'dNumDoc')).toEqual(['0000950']);
    expect(tag(x, 'cPaisRec')).toEqual(['BRA']);
    expect(tag(x, 'dTotGralOpe')).toEqual(['45.5']);
    // El KuDE muestra el número sacado del CDC
    const datos = JSON.parse(d.datosJson);
    expect(datos.notaCredito.numeroAsociado).toBe('001-081-0001500');
    expect(datos.notaCredito.fechaAsociado).toBe('2026-10-15');
    expect((await generarKude(d, DISENO_POR_DEFECTO)).subarray(0, 4).toString()).toBe('%PDF');
  });
  it('mismo número del ERP dos veces: 409', async () => {
    await expect(notaCredito({ cdcAsociado: cdcExterno(1501), motivo: 2, receptor: RECEPTOR_BRA, items: ITEMS, moneda: 'USD', tipoCambio: 7300, establecimiento: '001', puntoExpedicion: '005', numero: 950 }))
      .rejects.toThrow(/nota de crédito 001-005-0000950 ya existe/);
  });
  it('rechaza CDC inválido, de otro emisor o que no es factura', async () => {
    const malDv = cdcExterno(1502).slice(0, 43) + String((Number(cdcExterno(1502)[43]) + 1) % 10);
    expect(() => nc.notaCreditoSchema.parse({ cdcAsociado: malDv, motivo: 2, receptor: RECEPTOR_BRA, items: ITEMS })).toThrow(/CDC inválido/);
    await expect(notaCredito({ cdcAsociado: cdcExterno(1502, '80099999'), motivo: 2, receptor: RECEPTOR_BRA, items: ITEMS })).rejects.toThrow(/otro emisor/);
    const deNc = generarCDC({ tipoDocumento: 5, ruc: RUC, dv, establecimiento: '001', puntoExpedicion: '001', numero: 3, tipoContribuyente: 2, fechaEmision: new Date(), codigoSeguridad: '123456789' });
    await expect(notaCredito({ cdcAsociado: deNc, motivo: 2, receptor: RECEPTOR_BRA, items: ITEMS })).rejects.toThrow(/no es de una factura/);
  });
  it('exige receptor identificado e ítems completos', () => {
    expect(() => nc.notaCreditoSchema.parse({ cdcAsociado: cdcExterno(1503), motivo: 2, items: ITEMS })).toThrow(/receptor/);
    expect(() => nc.notaCreditoSchema.parse({ cdcAsociado: cdcExterno(1503), motivo: 2, receptor: RECEPTOR_BRA })).toThrow(/ítems/);
    expect(() => nc.notaCreditoSchema.parse({ cdcAsociado: cdcExterno(1503), motivo: 2, receptor: RECEPTOR_BRA, items: ITEMS, moneda: 'USD' })).toThrow(/Tipo de cambio/);
    expect(() => nc.notaCreditoSchema.parse({ motivo: 2, receptor: RECEPTOR_BRA, items: ITEMS })).toThrow(/documentoOrigenId, cdcAsociado o documentoImpreso/);
  });
  it('rechaza receptor "Sin Nombre"', async () => {
    await expect(notaCredito({ cdcAsociado: cdcExterno(1504), motivo: 2, items: ITEMS, receptor: { contribuyente: false, tipoOperacion: 2, tipoDocIdentidad: 5, numeroDocumento: '0', razonSocial: 'Sin Nombre' } }))
      .rejects.toThrow(/1331/);
  });
  it('si el CDC es de una factura de KuatiaHub, la vincula y controla el saldo', async () => {
    const f = await factura({ receptor: RECEPTOR_BRA });
    await prisma.documento.update({ where: { id: f.id }, data: { estado: 'aprobado' } });
    const ok = await notaCredito({ cdcAsociado: f.cdc, motivo: 2, receptor: RECEPTOR_BRA, items: [{ descripcion: 'Servicio', cantidad: 1, precioUnitario: 60000, tasaIva: 10 }] });
    expect(ok.documentoOrigenId).toBe(f.id);
    await expect(notaCredito({ cdcAsociado: f.cdc, motivo: 2, receptor: RECEPTOR_BRA, items: [{ descripcion: 'Servicio', cantidad: 1, precioUnitario: 60000, tasaIva: 10 }] }))
      .rejects.toThrow(/supera el saldo/);
  });
});

describe('nota de crédito sobre factura impresa (documentoImpreso)', () => {
  it('genera gCamDEAsoc tipo 2 con timbrado, caja, número y fecha', async () => {
    const d = await notaCredito({
      documentoImpreso: { timbrado: '15012345', establecimiento: '001', puntoExpedicion: '002', numero: 4567, fecha: '2025-12-20' },
      motivo: 1, receptor: { contribuyente: true, ruc: '80077074', dv: 9, razonSocial: 'SERAGRO S.A.' }, items: ITEMS,
    });
    expect(d.xmlFirmado).toContain(
      '<gCamDEAsoc><iTipDocAso>2</iTipDocAso><dDesTipDocAso>Impreso</dDesTipDocAso><dNTimDI>15012345</dNTimDI><dEstDocAso>001</dEstDocAso>' +
      '<dPExpDocAso>002</dPExpDocAso><dNumDocAso>0004567</dNumDocAso><iTipoDocAso>1</iTipoDocAso><dDTipoDocAso>Factura</dDTipoDocAso><dFecEmiDI>2025-12-20</dFecEmiDI></gCamDEAsoc>',
    );
    expect(JSON.parse(d.datosJson).notaCredito.numeroAsociado).toBe('001-002-0004567');
    expect((await generarKude(d, DISENO_POR_DEFECTO)).subarray(0, 4).toString()).toBe('%PDF');
    expect((await generarKude(d, { ...DISENO_POR_DEFECTO, formato: 'TICKET' })).subarray(0, 4).toString()).toBe('%PDF');
  });
  it('valida los datos de la factura impresa', () => {
    const base = { motivo: 1, receptor: RECEPTOR_BRA, items: ITEMS };
    expect(() => nc.notaCreditoSchema.parse({ ...base, documentoImpreso: { timbrado: '123', establecimiento: '001', puntoExpedicion: '002', numero: 1, fecha: '2025-12-20' } })).toThrow(/8 dígitos/);
    expect(() => nc.notaCreditoSchema.parse({ ...base, documentoImpreso: { timbrado: '15012345', establecimiento: '001', puntoExpedicion: '002', numero: 1, fecha: '20/12/2025' } })).toThrow(/AAAA-MM-DD/);
  });
});

describe('caracteres de control en descripciones', () => {
  it('la tabulación pasa a espacio en el XML y en lo guardado', async () => {
    expect(textoSifen('LOVALI JUST G FEM.\t100ML EDP C/S')).toBe('LOVALI JUST G FEM. 100ML EDP C/S');
    expect(textoSifen('A\r\nB\u0000 C  ')).toBe('A B C');
    const d = await factura({ items: [{ descripcion: 'LOVALI JUST G FEM.\t100ML EDP C/S', cantidad: 1, precioUnitario: 1000, tasaIva: 10 }] });
    expect(tag(d.xmlFirmado, 'dDesProSer')).toEqual(['LOVALI JUST G FEM. 100ML EDP C/S']);
    expect(d.xmlFirmado).not.toMatch(/\t/);
    expect(JSON.parse(d.datosJson).calculo.items[0].descripcion).toBe('LOVALI JUST G FEM. 100ML EDP C/S');
  });
  it('precio sin redondear (3,135 × 8 = 25,08)', async () => {
    const d = await factura({ moneda: 'USD', tipoCambio: 7300, items: [{ descripcion: 'X', cantidad: 8, precioUnitario: 3.135, tasaIva: 10 }] });
    expect(tag(d.xmlFirmado, 'dPUniProSer')).toEqual(['3.135']);
    expect(tag(d.xmlFirmado, 'dTotGralOpe')).toEqual(['25.08']);
  });
});

describe('inutilización de números', () => {
  const OK = { ok: true, codigo: '0600', mensaje: 'Evento registrado correctamente', xml: '<r/>', httpStatus: 200 };
  let timbradoId = '';
  beforeAll(async () => {
    const t = await prisma.timbrado.create({ data: { empresaId, numero: '12345678', fechaInicio: new Date('2026-01-01T12:00:00Z'), establecimiento: '001', puntoExpedicion: '009', rangoHasta: 1000 } });
    timbradoId = t.id;
  });
  const caja = { establecimiento: '001', puntoExpedicion: '009' };

  it('envía el evento rGeVeInu con timbrado, caja, rango y tipo', async () => {
    enviarEvento.mockResolvedValue(OK);
    const r = await inu.inutilizar(empresaId, inu.inutilizacionSchema.parse({ tipoDocumento: 1, ...caja, desde: 10, hasta: 12, motivo: 'Numeración salteada por el ERP' }));
    expect(r.estado).toBe('aprobado');
    const xml = enviarEvento.mock.calls[0][1];
    expect(xml).toContain('<rGeVeInu><dNumTim>12345678</dNumTim><dEst>001</dEst><dPunExp>009</dPunExp><dNumIn>0000010</dNumIn><dNumFin>0000012</dNumFin><iTiDE>1</iTiDE><mOtEve>Numeracion salteada por el ERP</mOtEve></rGeVeInu>');
    expect(xml).toContain('<Signature');
  });
  it('los números inutilizados no se usan: el ERP recibe 409 y la numeración automática los salta', async () => {
    await expect(factura({ ...caja, numero: 11 })).rejects.toThrow(/inutilizado/);
    await prisma.timbrado.update({ where: { id: timbradoId }, data: { ultimoNumero: 9 } });
    const d = await factura(caja);
    expect(d.numero).toBe(13);
  });
  it('no inutiliza números de documentos vigentes; sí de rechazados', async () => {
    enviarEvento.mockResolvedValue(OK);
    const d = await factura({ ...caja, numero: 20 });
    await expect(inu.inutilizar(empresaId, inu.inutilizacionSchema.parse({ timbradoId, desde: 18, hasta: 22, motivo: 'Prueba de rango' }))).rejects.toThrow(/001-009-0000020 generado/);
    expect(enviarEvento).not.toHaveBeenCalled();
    await prisma.documento.update({ where: { id: d.id }, data: { estado: 'rechazado' } });
    const r = await inu.inutilizar(empresaId, inu.inutilizacionSchema.parse({ timbradoId, desde: 18, hasta: 22, motivo: 'Documento rechazado' }));
    expect(r.estado).toBe('aprobado');
    // El rechazado ya no se puede reenviar ni corregir
    await expect(em.enviarDocumento(empresaId, d.id)).rejects.toThrow(/inutilizado/);
    await expect(em.regenerarDocumento(empresaId, d.id)).rejects.toThrow(/inutilizado/);
  });
  it('rechaza superposición, rango fuera del timbrado y datos inválidos', async () => {
    enviarEvento.mockResolvedValue(OK);
    await expect(inu.inutilizar(empresaId, inu.inutilizacionSchema.parse({ timbradoId, desde: 11, hasta: 12, motivo: 'Superpuesto' }))).rejects.toThrow(/se superpone/);
    await expect(inu.inutilizar(empresaId, inu.inutilizacionSchema.parse({ timbradoId, desde: 990, hasta: 1001, motivo: 'Fuera de rango' }))).rejects.toThrow(/fuera del habilitado/);
    expect(() => inu.inutilizacionSchema.parse({ timbradoId, desde: 5, hasta: 4, motivo: 'Al revés' })).toThrow(/mayor que/);
    expect(() => inu.inutilizacionSchema.parse({ timbradoId, desde: 5, hasta: 6, motivo: 'abc' })).toThrow(/5 caracteres/);
    expect(enviarEvento).not.toHaveBeenCalled();
  });
  it('si SIFEN rechaza, el rango queda libre', async () => {
    enviarEvento.mockResolvedValue({ ok: false, codigo: '4000', mensaje: 'Rechazado', xml: '<r/>', httpStatus: 200 });
    const r = await inu.inutilizar(empresaId, inu.inutilizacionSchema.parse({ timbradoId, desde: 30, hasta: 31, motivo: 'Prueba rechazo' }));
    expect(r.estado).toBe('rechazado');
    const d = await factura({ ...caja, numero: 30 });
    expect(d.numero).toBe(30);
  });
  it('Id de evento correlativo entre cancelaciones e inutilizaciones', async () => {
    const ids = (await prisma.inutilizacion.findMany({ where: { empresaId }, orderBy: { createdAt: 'asc' } })).map((i) => i.idEvento);
    expect(new Set(ids).size).toBe(ids.length);
    expect(await em.siguienteIdEvento(empresaId)).toBe(ids.length + 1);
  });
});
