// Cancelación (motivo sin tildes), resumen mensual neto y nota de crédito sobre factura "Sin Nombre".
import { describe, expect, it } from 'vitest';
import { motivoSifen } from '../src/sifen/eventos.js';
import { inicioMesPy, resumenVentas } from '../src/rutas/documentos.js';
import { esInnominado } from '../src/servicios/notaCredito.js';

describe('motivo de eventos', () => {
  it('quita tildes, ñ y caracteres de control', () => {
    expect(motivoSifen('Cancelación de factura: año  pasado\n¡ok!')).toBe('Cancelacion de factura: ano pasado ok!');
  });
  it('un motivo ASCII queda igual', () => {
    expect(motivoSifen('Prueba de cancelacion de nota de credito')).toBe('Prueba de cancelacion de nota de credito');
  });
});

describe('resumen mensual', () => {
  const g = (tipoDocumento: number, total: number, iva: number, n = 1) => ({ tipoDocumento, _count: n, _sum: { totalGeneral: total, totalIva: iva } });
  it('factura de 11.000 con nota de crédito total: neto 0', () => {
    expect(resumenVentas([g(1, 11000, 1000), g(5, 11000, 1000)])).toEqual({ cantidad: 1, total: 0, iva: 0 });
  });
  it('remisiones y autofacturas no cuentan; notas de débito suman', () => {
    expect(resumenVentas([g(1, 50000, 4545, 2), g(4, 30000, 0), g(7, 0, 0), g(6, 5000, 455)])).toEqual({ cantidad: 2, total: 55000, iva: 5000 });
  });
  it('el mes empieza a las 00:00 de Paraguay', () => {
    expect(inicioMesPy(new Date('2026-12-01T02:00:00Z')).toISOString()).toBe('2026-11-01T03:00:00.000Z'); // 30/11 23:00 en PY
    expect(inicioMesPy(new Date('2026-12-01T04:00:00Z')).toISOString()).toBe('2026-12-01T03:00:00.000Z');
  });
});

describe('nota de crédito', () => {
  it('detecta la factura a "Sin Nombre"', () => {
    expect(esInnominado({ contribuyente: false, tipoDocIdentidad: 5, numeroDocumento: '0' })).toBe(true);
    expect(esInnominado({ contribuyente: false, tipoDocIdentidad: 1, numeroDocumento: '1234567' })).toBe(false);
    expect(esInnominado({ contribuyente: true })).toBe(false);
  });
});
