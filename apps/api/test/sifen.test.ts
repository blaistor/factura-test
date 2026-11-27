import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { calcularDV } from '../src/sifen/dv.js';
import { generarCDC, validarCDC, generarCodigoSeguridad } from '../src/sifen/cdc.js';
import { calcularDocumento } from '../src/sifen/calculos.js';
import { construirXmlFactura, agregarQR, type DatosFactura } from '../src/sifen/xml.js';
import { cargarCertificado, generarCertificadoDesarrollo } from '../src/sifen/certificado.js';
import { firmarXml, verificarFirma } from '../src/sifen/firma.js';
import { generarUrlQR } from '../src/sifen/qr.js';
import { construirEventoCancelacion } from '../src/sifen/eventos.js';

describe('respuestas SIFEN', () => {
  it('decodifica acentos', async () => {
    const { decodificarEntidades } = await import('../src/sifen/soap.js');
    expect(decodificarEntidades('Autorizaci&#243;n del DE satisfactoria')).toBe('Autorización del DE satisfactoria');
    expect(decodificarEntidades('N&#250;mero &amp; timbrado')).toBe('Número & timbrado');
  });
});

describe('dígito verificador', () => {
  it('calcula el DV módulo 11', () => {
    // Cálculo manual: 80000000 → 8*9=72 → 72 % 11 = 6 → 11-6 = 5
    expect(calcularDV('80000000')).toBe(5);
    // resto 0 o 1 → DV 0
    expect(calcularDV('0')).toBe(0);
  });
});

describe('CDC', () => {
  it('genera 44 dígitos con DV válido', () => {
    const cdc = generarCDC({
      tipoDocumento: 1,
      ruc: '80000000',
      dv: 5,
      establecimiento: '001',
      puntoExpedicion: '001',
      numero: 1,
      tipoContribuyente: 2,
      fechaEmision: new Date('2026-11-04T15:00:00Z'),
      codigoSeguridad: '123456789',
    });
    expect(cdc).toHaveLength(44);
    expect(cdc.startsWith('0180000000500100100000012202611041123456789')).toBe(true);
    expect(validarCDC(cdc)).toBe(true);
  });

  it('código de seguridad tiene 9 dígitos', () => {
    expect(generarCodigoSeguridad()).toMatch(/^\d{9}$/);
  });
});

describe('cálculo de IVA', () => {
  it('desglosa IVA incluido 10%, 5% y exento', () => {
    const c = calcularDocumento([
      { codigo: 'A', descripcion: 'Prod 10', unidadMedida: 77, cantidad: 2, precioUnitario: 55000, tasaIva: 10 },
      { codigo: 'B', descripcion: 'Prod 5', unidadMedida: 77, cantidad: 1, precioUnitario: 21000, tasaIva: 5 },
      { codigo: 'C', descripcion: 'Exento', unidadMedida: 77, cantidad: 1, precioUnitario: 5000, tasaIva: 0 },
    ]);
    expect(c.totales.totalGeneral).toBe(136000);
    expect(c.totales.iva10).toBe(10000);
    expect(c.totales.iva5).toBe(1000);
    expect(c.totales.totalIva).toBe(11000);
    expect(c.totales.subExento).toBe(5000);
    expect(c.totales.baseGravada10).toBe(100000);
  });
});

describe('XML, firma y QR', () => {
  const password = 'prueba';
  const cert = cargarCertificado(generarCertificadoDesarrollo('EMPRESA DEMO S.A.', password), password);
  const fecha = new Date('2026-11-04T15:00:00Z');
  const cdc = generarCDC({
    tipoDocumento: 1, ruc: '80000000', dv: 5, establecimiento: '001', puntoExpedicion: '001',
    numero: 7, tipoContribuyente: 2, fechaEmision: fecha, codigoSeguridad: '000000123',
  });
  const datos: DatosFactura = {
    cdc,
    codigoSeguridad: '000000123',
    fechaEmision: fecha,
    fechaFirma: fecha,
    timbrado: { numero: '12345678', fechaInicio: new Date('2026-01-01T12:00:00Z'), establecimiento: '001', puntoExpedicion: '001' },
    numero: 7,
    emisor: {
      ruc: '80000000', dv: 5, tipoContribuyente: 2, razonSocial: 'EMPRESA DEMO S.A.', direccion: 'Calle 1',
      numeroCasa: '123', departamentoCodigo: 1, departamentoDesc: 'CAPITAL', ciudadCodigo: 1,
      ciudadDesc: 'ASUNCION (DISTRITO)', telefono: '021000000', email: 'demo@empresa.test',
      actividadCodigo: '62010', actividadDesc: 'Actividades de programación informática',
    },
    receptor: { contribuyente: false, tipoOperacion: 2, tipoDocIdentidad: 1, numeroDocumento: '1234567', razonSocial: 'Juan Pérez & Cía' },
    tipoTransaccion: 1,
    condicion: 1,
    calculo: calcularDocumento([{ codigo: 'A', descripcion: 'Servicio <web>', unidadMedida: 77, cantidad: 1, precioUnitario: 110000, tasaIva: 10 }]),
  };

  it('construye, firma y verifica', () => {
    const xml = construirXmlFactura(datos);
    expect(xml).toContain(`<DE Id="${cdc}">`);
    expect(xml).toContain('Juan Pérez &amp; Cía');
    expect(xml).toContain('<dTotGralOpe>110000</dTotGralOpe>');
    expect(xml).toContain('<dIVA10>10000</dIVA10>');

    const { xml: firmado, digestValue } = firmarXml(xml, cert);
    expect(firmado).toContain(`URI="#${cdc}"`);
    expect(firmado.indexOf('</DE>')).toBeLessThan(firmado.indexOf('<Signature'));

    const url = generarUrlQR({
      ambiente: 'test', cdc, fechaEmision: fecha, receptorId: '1234567', esContribuyente: false,
      totalGeneral: 110000, totalIva: 10000, cantidadItems: 1, digestValue, idCsc: '0001',
      csc: 'ABCD0000000000000000000000000000', decimales: 0,
    });
    expect(url).toMatch(/^https:\/\/ekuatia\.set\.gov\.py\/consultas-test\/qr\?nVersion=150&Id=\d{44}/);
    const [params, hash] = url.split('?')[1].split('&cHashQR=');
    expect(hash).toBe(crypto.createHash('sha256').update(params + 'ABCD0000000000000000000000000000').digest('hex'));

    const final = agregarQR(firmado, url);
    expect(final).toMatch(/<\/Signature><gCamFuFD><dCarQR>.*&amp;cHashQR=.*<\/dCarQR><\/gCamFuFD><\/rDE>$/);
    expect(verificarFirma(final, cert.certPem)).toBe(true);
    // Alterar el DE invalida la firma
    expect(verificarFirma(final.replace('110000', '990000'), cert.certPem)).toBe(false);
  });

  it('construye la nota de crédito con documento asociado y sin condición de operación', () => {
    const cdcFactura = cdc;
    const xml = construirXmlFactura({ ...datos, tipoDocumento: 5, notaCredito: { motivo: 2, cdcAsociado: cdcFactura } });
    expect(xml).toContain('<iTiDE>5</iTiDE><dDesTiDE>Nota de crédito electrónica</dDesTiDE>');
    expect(xml).toContain('<gCamNCDE><iMotEmi>2</iMotEmi><dDesMotEmi>Devolución</dDesMotEmi></gCamNCDE>');
    expect(xml).toMatch(/<\/gTotSub><gCamDEAsoc><iTipDocAso>1<\/iTipDocAso><dDesTipDocAso>Electrónico<\/dDesTipDocAso><dCdCDERef>\d{44}<\/dCdCDERef><\/gCamDEAsoc><\/DE>/);
    expect(xml).not.toContain('<iTipTra>');
    expect(xml).not.toContain('<gCamCond>');
    expect(xml).not.toContain('<gCamFE>');
  });

  it('en el documento va solo la actividad principal aunque haya secundarias', () => {
    const un = construirXmlFactura(datos);
    expect(un.match(/<gActEco>/g)).toHaveLength(1);
    const xml = construirXmlFactura({
      ...datos,
      emisor: {
        ...datos.emisor,
        actividadesSecundarias: JSON.stringify([
          { codigo: '47410', descripcion: 'Comercio al por menor de computadoras' },
          { codigo: '62010', descripcion: 'repetida: se ignora' },
          { codigo: '95110', descripcion: 'Reparación de computadoras' },
        ]),
      },
    });
    expect(xml.match(/<gActEco>/g)).toHaveLength(1);
    expect(xml).toContain('<gActEco><cActEco>62010</cActEco><dDesActEco>Actividades de programación informática</dDesActEco></gActEco></gEmis>');
    expect(xml).not.toContain('47410');
  });

  it('firma el evento de cancelación', () => {
    const ev = construirEventoCancelacion(cdc, 'Error en datos del cliente', cert);
    expect(ev).toContain('<rGeVeCan>');
    expect(ev).toMatch(/<\/rEve><Signature/);
    expect(verificarFirma(ev, cert.certPem)).toBe(true);
  });
});
