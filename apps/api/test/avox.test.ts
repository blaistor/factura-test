// Casos de facturación de AVOX S.A. (análisis de 3.361 facturas reales). SIFEN no interviene: solo se genera y firma.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FACTURA, crearEmpresa, usarBaseTemporal } from './ayuda.js';

const limpiar = usarBaseTemporal('avox');
const { prisma } = await import('../src/db.js');
const em = await import('../src/servicios/emision.js');
const { generarKude, DISENO_POR_DEFECTO } = await import('../src/servicios/kude.js');

let empresaId = '';
const base = { tipoTransaccion: 1, condicion: 1, moneda: 'PYG', enviar: false } as const;
const emitir = (extra: Record<string, unknown>) => em.emitirFactura(empresaId, em.facturaSchema.parse({ ...FACTURA, ...base, ...extra }));
const tag = (xml: string, t: string) => [...xml.matchAll(new RegExp(`<${t}>([^<]*)</${t}>`, 'g'))].map((m) => m[1]);
const ultimo = async (punto: string) => (await prisma.timbrado.findFirstOrThrow({ where: { empresaId, puntoExpedicion: punto } })).ultimoNumero;

beforeAll(async () => {
  const e = await crearEmpresa('80000003', 'AVOX PRUEBA S.A.');
  empresaId = e.id;
  // Mismo timbrado, otra caja (punto de expedición 005)
  await prisma.timbrado.create({ data: { empresaId, numero: '12345678', fechaInicio: new Date('2026-01-01T12:00:00Z'), establecimiento: '001', puntoExpedicion: '005' } });
});
afterAll(async () => {
  await prisma.$disconnect();
  limpiar();
});

describe('tipo de impuesto por empresa', () => {
  it('por defecto IVA (1)', async () => {
    const d = await emitir({});
    expect(tag(d.xmlFirmado, 'iTImp')).toEqual(['1']);
  });
  it('IVA - Renta (5) si la empresa lo tiene configurado', async () => {
    await prisma.empresa.update({ where: { id: empresaId }, data: { tipoImpuesto: 5 } });
    const d = await emitir({});
    expect(tag(d.xmlFirmado, 'iTImp')).toEqual(['5']);
    expect(tag(d.xmlFirmado, 'dDesTImp')).toEqual(['IVA - Renta']);
    await prisma.empresa.update({ where: { id: empresaId }, data: { tipoImpuesto: 1 } });
  });
});

describe('ítems', () => {
  it('código de barras en dInfItem (después de la cantidad)', async () => {
    const d = await emitir({ items: [{ descripcion: 'Gaseosa', cantidad: 1, precioUnitario: 8000, tasaIva: 10, codigoBarras: '7840050000123' }] });
    expect(tag(d.xmlFirmado, 'dInfItem')).toEqual(['7840050000123']);
    expect(d.xmlFirmado).toMatch(/<dCantProSer>1<\/dCantProSer><dInfItem>7840050000123<\/dInfItem><gValorItem>/);
  });
  it('IVA 10 %, 5 % y exento en la misma factura', async () => {
    const d = await emitir({
      items: [
        { descripcion: 'A', cantidad: 1, precioUnitario: 11000, tasaIva: 10 },
        { descripcion: 'B', cantidad: 1, precioUnitario: 10500, tasaIva: 5 },
        { descripcion: 'C', cantidad: 1, precioUnitario: 5000, tasaIva: 0 },
      ],
    });
    const x = d.xmlFirmado;
    expect(tag(x, 'dIVA10')).toEqual(['1000']);
    expect(tag(x, 'dIVA5')).toEqual(['500']);
    expect(tag(x, 'dSubExe')).toEqual(['5000']);
    expect(tag(x, 'dTotGralOpe')).toEqual(['26500']);
  });
  it('41 ítems en una factura', async () => {
    const items = Array.from({ length: 41 }, (_, i) => ({ descripcion: `Item ${i + 1}`, cantidad: 1, precioUnitario: 1000 + i, tasaIva: 10 }));
    const d = await emitir({ items });
    expect(tag(d.xmlFirmado, 'dDesProSer')).toHaveLength(41);
  });
});

describe('validaciones antes de enviar', () => {
  it('rechaza JSON vacío y factura sin ítems', () => {
    expect(() => em.facturaSchema.parse({})).toThrow(/no tiene ítems/);
    expect(() => em.facturaSchema.parse({ items: [] })).toThrow(/al menos un ítem/);
  });
  it('rechaza ítems sin precio o con precio cero, sin consumir número', async () => {
    const antes = await ultimo('001');
    await expect(emitir({ items: [{ descripcion: 'Sin precio', cantidad: 1, tasaIva: 10 }] })).rejects.toThrow(/precioUnitario/);
    await expect(emitir({ items: [{ descripcion: 'Gratis', cantidad: 1, precioUnitario: 0, tasaIva: 10 }] })).rejects.toThrow(/mayor a cero/);
    expect(await ultimo('001')).toBe(antes);
  });
});

describe('caja y numeración', () => {
  it('elige la caja por establecimiento y punto de expedición; el número lo asigna KuatiaHub', async () => {
    const a = await emitir({ establecimiento: '001', puntoExpedicion: '005' });
    const b = await emitir({ establecimiento: '001', puntoExpedicion: '005' });
    expect(a.numeroCompleto).toBe('001-005-0000001');
    expect(b.numeroCompleto).toBe('001-005-0000002');
    expect(tag(a.xmlFirmado, 'dPunExp')).toEqual(['005']);
  });
  it('caja inexistente: error claro', async () => {
    await expect(emitir({ establecimiento: '001', puntoExpedicion: '009' })).rejects.toThrow(/caja 001-009/);
  });
  it('formato de caja inválido', () => {
    expect(() => em.facturaSchema.parse({ ...FACTURA, puntoExpedicion: '5' })).toThrow(/3 dígitos/);
  });
});

describe('número enviado por el ERP', () => {
  // Caja propia para estas pruebas: 001-007
  beforeAll(async () => {
    await prisma.timbrado.create({ data: { empresaId, numero: '12345678', fechaInicio: new Date('2026-01-01T12:00:00Z'), establecimiento: '001', puntoExpedicion: '007', rangoHasta: 5000 } });
  });
  const caja = { establecimiento: '001', puntoExpedicion: '007' };

  it('usa el número del ERP en el número, el CDC y el XML', async () => {
    const d = await emitir({ ...caja, numero: 1234 });
    expect(d.numeroCompleto).toBe('001-007-0001234');
    expect(d.cdc.slice(11, 24)).toBe('0010070001234'); // CDC: tipo(2) RUC(8) DV(1) est(3) punto(3) número(7)
    expect(tag(d.xmlFirmado, 'dNumDoc')).toEqual(['0001234']);
    expect(await ultimo('007')).toBe(1234);
  });
  it('número repetido: 409 con los datos de la factura existente, sin emitir', async () => {
    await expect(emitir({ ...caja, numero: 1234 })).rejects.toThrow(/001-007-0001234 ya existe/);
    expect(await prisma.documento.count({ where: { empresaId, numeroCompleto: '001-007-0001234' } })).toBe(1);
  });
  it('se aceptan saltos; una emisión sin número sigue después del mayor del ERP', async () => {
    await emitir({ ...caja, numero: 1240 });
    const sinNumero = await emitir(caja);
    expect(sinNumero.numero).toBe(1241);
    const hueco = await emitir({ ...caja, numero: 1237 }); // número libre más bajo
    expect(hueco.numero).toBe(1237);
    expect(await ultimo('007')).toBe(1241);
  });
  it('fuera del rango del timbrado: error claro', async () => {
    await expect(emitir({ ...caja, numero: 5001 })).rejects.toThrow(/fuera del rango/);
  });
  it('si la emisión falla, el contador vuelve a su valor anterior', async () => {
    const antes = await ultimo('007');
    await expect(emitir({ ...caja, numero: 1300, items: [{ descripcion: 'X', cantidad: 1, precioUnitario: 1000, tasaIva: 10, productoId: 'no-existe' }] })).rejects.toThrow();
    expect(await ultimo('007')).toBe(antes);
  });
  it('el mismo número enviado dos veces a la vez: se emite una sola', async () => {
    const r = await Promise.allSettled([emitir({ ...caja, numero: 1400 }), emitir({ ...caja, numero: 1400 })]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.documento.count({ where: { empresaId, numeroCompleto: '001-007-0001400' } })).toBe(1);
  });
  it('número inválido', () => {
    expect(() => em.facturaSchema.parse({ ...FACTURA, numero: 12.5 })).toThrow(/sin decimales/);
    expect(() => em.facturaSchema.parse({ ...FACTURA, numero: '1234' })).toThrow(/número entero/);
  });
});

describe('forma de pago al contado', () => {
  it('efectivo por defecto', async () => {
    expect(tag((await emitir({})).xmlFirmado, 'iTiPago')).toEqual(['1']);
  });
  it('tarjeta de crédito con grupo gPagTarCD', async () => {
    const d = await emitir({ pago: { tipo: 3, tarjeta: { denominacion: 1 } } });
    expect(tag(d.xmlFirmado, 'iTiPago')).toEqual(['3']);
    expect(d.xmlFirmado).toMatch(/<gPagTarCD><iDenTarj>1<\/iDenTarj><dDesDenTarj>Visa<\/dDesDenTarj><iForProPa>1<\/iForProPa><\/gPagTarCD>/);
  });
  it('tarjeta de débito sin datos: "Otro" por POS', async () => {
    const d = await emitir({ pago: { tipo: 4 } });
    expect(d.xmlFirmado).toMatch(/<iTiPago>4<\/iTiPago><dDesTiPag>Tarjeta de débito<\/dDesTiPag>/);
    expect(tag(d.xmlFirmado, 'iDenTarj')).toEqual(['99']);
  });
  it('cheque con número y banco; sin datos se rechaza', async () => {
    const d = await emitir({ pago: { tipo: 2, cheque: { numero: '12345', banco: 'Banco X' } } });
    expect(d.xmlFirmado).toMatch(/<gPagCheq><dNumCheq>12345<\/dNumCheq><dBcoEmi>Banco X<\/dBcoEmi><\/gPagCheq>/);
    expect(() => em.facturaSchema.parse({ ...FACTURA, pago: { tipo: 2 } })).toThrow(/número y banco/);
  });
  it('transferencia', async () => {
    expect(tag((await emitir({ pago: { tipo: 5 } })).xmlFirmado, 'dDesTiPag')).toEqual(['Transferencia']);
  });
  it('crédito a 30 días: sin pago al contado', async () => {
    const d = await emitir({ condicion: 2, plazoCredito: '30 días', pago: { tipo: 5 } });
    expect(tag(d.xmlFirmado, 'dPlazoCre')).toEqual(['30 días']);
    expect(d.xmlFirmado).not.toMatch(/iTiPago/);
  });
});

describe('receptor', () => {
  it('nombre de fantasía y distrito opcionales, en el orden del esquema', async () => {
    const d = await emitir({
      receptor: {
        contribuyente: true, tipoOperacion: 1, ruc: '80077074', dv: 9, razonSocial: 'SERAGRO SA', nombreFantasia: 'SERAGRO',
        direccion: 'Ruta 10', departamentoCodigo: 18, departamentoDesc: 'CANINDEYU', distritoCodigo: 223, distritoDesc: 'SALTO DEL GUAIRA',
        ciudadCodigo: 4738, ciudadDesc: 'SALTO DEL GUAIRA',
      },
    });
    expect(d.xmlFirmado).toMatch(/<dNomRec>SERAGRO SA<\/dNomRec><dNomFanRec>SERAGRO<\/dNomFanRec><dDirRec>/);
    expect(d.xmlFirmado).toMatch(/<dDesDepRec>CANINDEYU<\/dDesDepRec><cDisRec>223<\/cDisRec><dDesDisRec>SALTO DEL GUAIRA<\/dDesDisRec><cCiuRec>/);
  });
  it('rechaza un dígito verificador incorrecto antes de enviar', () => {
    expect(() => em.facturaSchema.parse({ ...FACTURA, receptor: { contribuyente: true, ruc: '80077074', dv: 0, razonSocial: 'X' } })).toThrow(/es 9/);
  });
  it('cliente extranjero de Brasil (B2F, cédula extranjera)', async () => {
    const d = await emitir({
      receptor: { contribuyente: false, tipoOperacion: 4, tipoDocIdentidad: 3, numeroDocumento: 'FZ123456', razonSocial: 'JOAO DA SILVA', pais: 'BRA', direccion: 'Rua 1' },
    });
    const x = d.xmlFirmado;
    expect(tag(x, 'iTiOpe')).toEqual(['4']);
    expect(tag(x, 'cPaisRec')).toEqual(['BRA']);
    expect(tag(x, 'iTipIDRec')).toEqual(['3']);
  });
});

describe('moneda y KuDE', () => {
  it('USD con decimales y tipo de cambio', async () => {
    const d = await emitir({ moneda: 'USD', tipoCambio: 7350.5, items: [{ descripcion: 'Servicio', cantidad: 1.5, precioUnitario: 10.25, tasaIva: 10 }] });
    const x = d.xmlFirmado;
    expect(tag(x, 'cMoneOpe')).toEqual(['USD']);
    expect(tag(x, 'dTiCam')).toEqual(['7350.5']);
    expect(tag(x, 'dTotGralOpe')).toEqual(['15.38']);
    expect(tag(x, 'dTotalGs')).toEqual([String(Math.round(15.38 * 7350.5))]);
  });
  it('KuDE en formato ticket con código de barras', async () => {
    const d = await emitir({ items: [{ descripcion: 'Gaseosa', cantidad: 1, precioUnitario: 8000, tasaIva: 10, codigoBarras: '7840050000123' }] });
    const pdf = await generarKude(d, { ...DISENO_POR_DEFECTO, formato: 'TICKET' });
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
  });
});
