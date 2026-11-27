// Facturas a crédito: plazo, vencimiento y validaciones. SIFEN no interviene: solo se genera y firma.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FACTURA, crearEmpresa, usarBaseTemporal } from './ayuda.js';

const limpiar = usarBaseTemporal('credito');
const { prisma } = await import('../src/db.js');
const em = await import('../src/servicios/emision.js');
const { generarKude, textoCredito, DISENO_POR_DEFECTO } = await import('../src/servicios/kude.js');

let empresaId = '';
const emitir = (extra: Record<string, unknown>) => em.emitirFactura(empresaId, em.facturaSchema.parse({ ...FACTURA, ...extra }));
const tag = (xml: string, t: string) => [...xml.matchAll(new RegExp(`<${t}>([^<]*)</${t}>`, 'g'))].map((m) => m[1]);
const datos = (d: { datosJson: string }) => JSON.parse(d.datosJson);
const ultimo = async () => (await prisma.timbrado.findFirstOrThrow({ where: { empresaId } })).ultimoNumero;
const hoy = () => em.fechaPy(new Date());
const masDias = (n: number) => new Date(Date.parse(`${hoy()}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  empresaId = (await crearEmpresa('80000010', 'CREDITO S.A.')).id;
});
afterAll(async () => {
  await prisma.$disconnect();
  limpiar();
});

describe('resolverCredito (fechas en hora de Paraguay)', () => {
  // 24/11/2026 23:30 en Paraguay = 25/11/2026 02:30 UTC: la emisión es del 24
  const emision = new Date('2026-11-25T02:30:00Z');
  const r = (x: Record<string, unknown>) => em.resolverCredito({ condicion: 2, ...x } as never, emision);

  it('contado: sin datos de crédito aunque hayan quedado del formulario', () => {
    expect(em.resolverCredito({ condicion: 1, plazoDias: 30, vencimiento: '2026-12-24', plazoCredito: '30 días' }, emision)).toBeUndefined();
  });
  it('plazo en días → vencimiento', () => {
    expect(r({ plazoDias: 30 })).toEqual({ plazoCredito: '30 días', plazoDias: 30, vencimiento: '2026-12-24' });
  });
  it('vencimiento → días', () => {
    expect(r({ vencimiento: '2027-01-23' })).toEqual({ plazoCredito: '60 días', plazoDias: 60, vencimiento: '2027-01-23' });
  });
  it('plazo y vencimiento que coinciden', () => {
    expect(r({ plazoDias: 30, vencimiento: '2026-12-24' })?.plazoDias).toBe(30);
  });
  it('plazo y vencimiento contradictorios', () => {
    expect(() => r({ plazoDias: 30, vencimiento: '2026-12-31' })).toThrow(/no coinciden/);
  });
  it('vencimiento el mismo día o antes de la emisión', () => {
    expect(() => r({ vencimiento: '2026-11-24' })).toThrow(/posterior/);
    expect(() => r({ vencimiento: '2026-11-01' })).toThrow(/posterior/);
  });
  it('fecha inexistente', () => {
    expect(() => r({ vencimiento: '2026-02-30' })).toThrow(/no existe/);
  });
  it('sin plazo ni vencimiento', () => {
    expect(() => r({})).toThrow(/indique el plazo/);
  });
  it('API: solo el texto del plazo', () => {
    expect(r({ plazoCredito: '45 dias' })).toEqual({ plazoCredito: '45 días', plazoDias: 45, vencimiento: '2027-01-08' });
    expect(r({ plazoCredito: 'Fin de mes' })).toEqual({ plazoCredito: 'Fin de mes' });
  });
  it('API: texto del plazo distinto de los días', () => {
    expect(() => r({ plazoCredito: '60 días', plazoDias: 30 })).toThrow(/no coincide/);
    expect(() => r({ plazoCredito: 'Fin de mes', plazoDias: 30 })).toThrow(/no coincide/);
  });
  it('esquema: días con decimales o cero', () => {
    expect(() => em.facturaSchema.parse({ ...FACTURA, condicion: 2, plazoDias: 0 })).toThrow(/al menos 1 día/);
    expect(() => em.facturaSchema.parse({ ...FACTURA, condicion: 2, plazoDias: 1.5 })).toThrow(/sin decimales/);
    expect(() => em.facturaSchema.parse({ ...FACTURA, condicion: 2, vencimiento: '24/12/2026' })).toThrow(/AAAA-MM-DD/);
  });
});

describe('emisión a crédito', () => {
  it('guarda plazo y vencimiento, y el XML lleva crédito a plazo sin pago al contado', async () => {
    const d = await emitir({ condicion: 2, plazoDias: 30 });
    expect(tag(d.xmlFirmado, 'iCondOpe')).toEqual(['2']);
    expect(tag(d.xmlFirmado, 'iCondCred')).toEqual(['1']);
    expect(tag(d.xmlFirmado, 'dPlazoCre')).toEqual(['30 días']);
    expect(d.xmlFirmado).not.toMatch(/gPaConEIni/);
    expect(datos(d)).toMatchObject({ condicion: 2, plazoCredito: '30 días', plazoDias: 30, vencimiento: masDias(30) });
    expect(textoCredito(datos(d))).toBe(`Plazo: 30 días  ·  Vence: ${masDias(30).split('-').reverse().join('/')}`);
    expect((await generarKude(d, DISENO_POR_DEFECTO)).subarray(0, 4).toString()).toBe('%PDF');
    expect((await generarKude(d, { ...DISENO_POR_DEFECTO, formato: 'TICKET' })).subarray(0, 4).toString()).toBe('%PDF');
  });

  it('corregir y reenviar conserva las condiciones del crédito', async () => {
    const d = await emitir({ condicion: 2, vencimiento: masDias(15) });
    const c = await em.regenerarDocumento(empresaId, d.id, { receptor: { ...FACTURA.receptor, razonSocial: 'Otro nombre' } as never });
    const nuevo = await prisma.documento.findUniqueOrThrow({ where: { id: c.id } });
    expect(tag(nuevo.xmlFirmado, 'dPlazoCre')).toEqual(['15 días']);
    expect(datos(nuevo)).toMatchObject({ plazoDias: 15, vencimiento: masDias(15) });
  });

  it('datos incompletos o contradictorios: no se emite ni se consume número', async () => {
    const antes = await ultimo();
    await expect(emitir({ condicion: 2 })).rejects.toThrow(/indique el plazo/);
    await expect(emitir({ condicion: 2, plazoDias: 10, vencimiento: masDias(20) })).rejects.toThrow(/no coinciden/);
    await expect(emitir({ condicion: 2, vencimiento: hoy() })).rejects.toThrow(/posterior/);
    expect(await ultimo()).toBe(antes);
  });

  it('contado: igual que antes y sin restos del crédito', async () => {
    const d = await emitir({ condicion: 1, plazoDias: 30, vencimiento: masDias(30), plazoCredito: '30 días' });
    expect(tag(d.xmlFirmado, 'iCondOpe')).toEqual(['1']);
    expect(d.xmlFirmado).not.toMatch(/gPagCred|dPlazoCre/);
    expect(d.xmlFirmado).toMatch(/gPaConEIni/);
    const j = datos(d);
    expect([j.plazoCredito, j.plazoDias, j.vencimiento]).toEqual([undefined, undefined, undefined]);
    expect(textoCredito(j)).toBe('');
  });
});
