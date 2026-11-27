import { describe, expect, it } from 'vitest';
import { ambienteSeguro } from '../src/servicios/emision.js';

const AMBOS = ['test', 'prod'] as const;

describe('bloqueo "Solo ambiente de pruebas"', () => {
  it('permite test cuando está bloqueada', () => {
    expect(ambienteSeguro({ ambiente: 'test', soloPruebas: true }, AMBOS)).toBe('test');
  });

  it('impide producción cuando está bloqueada', () => {
    expect(() => ambienteSeguro({ ambiente: 'prod', soloPruebas: true }, AMBOS)).toThrow(/pruebas/);
  });

  it('permite producción solo sin bloqueo', () => {
    expect(ambienteSeguro({ ambiente: 'prod', soloPruebas: false }, AMBOS)).toBe('prod');
  });

  it('rechaza ambientes desconocidos', () => {
    expect(() => ambienteSeguro({ ambiente: 'otro', soloPruebas: false }, AMBOS)).toThrow();
  });
});

describe('candado de la instalación (SIFEN_AMBIENTES)', () => {
  it('por defecto la instalación es solo de pruebas', () => {
    expect(ambienteSeguro({ ambiente: 'test', soloPruebas: true })).toBe('test');
    expect(() => ambienteSeguro({ ambiente: 'prod', soloPruebas: false })).toThrow(/solo de PRUEBAS/);
  });

  it('la instalación de pruebas nunca va a producción, aunque se quite el bloqueo', () => {
    expect(() => ambienteSeguro({ ambiente: 'prod', soloPruebas: false }, ['test'])).toThrow(/solo de PRUEBAS/);
  });

  it('la instalación de producción no opera con sifen-test', () => {
    expect(() => ambienteSeguro({ ambiente: 'test', soloPruebas: true }, ['prod'])).toThrow(/PRODUCCIÓN/);
    expect(ambienteSeguro({ ambiente: 'prod', soloPruebas: false }, ['prod'])).toBe('prod');
  });
});
