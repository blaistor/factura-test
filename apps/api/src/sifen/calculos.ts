// Cálculo de ítems y totales de IVA según el Manual Técnico v150.
// En Paraguay los precios se expresan con IVA incluido.

export interface ItemEntrada {
  codigo: string;
  descripcion: string;
  unidadMedida: number;
  cantidad: number;
  precioUnitario: number; // IVA incluido
  descuentoUnitario?: number;
  tasaIva: 0 | 5 | 10; // 0 = exento
  codigoBarras?: string | null; // se informa en dInfItem
}

export interface ItemCalculado extends ItemEntrada {
  descuentoUnitario: number;
  porcentajeDescuento: number;
  afectacionIva: 1 | 3;
  proporcionIva: number;
  totalBruto: number; // dTotBruOpeItem
  totalOperacion: number; // dTotOpeItem
  baseGravada: number; // dBasGravIVA
  liquidacionIva: number; // dLiqIVAItem
  baseExenta: number; // dBasExe
}

export interface Totales {
  subExento: number;
  subExonerado: number;
  sub5: number;
  sub10: number;
  totalOperacion: number;
  totalDescuento: number;
  totalGeneral: number;
  iva5: number;
  iva10: number;
  totalIva: number;
  baseGravada5: number;
  baseGravada10: number;
  totalBaseGravada: number;
}

export interface CalculoDocumento {
  moneda: string;
  decimales: number;
  items: ItemCalculado[];
  totales: Totales;
}

export const redondear = (n: number, dec: number) => {
  const f = 10 ** dec;
  return Math.round((n + Number.EPSILON) * f) / f;
};

const suma = (arr: number[]) => arr.reduce((a, b) => a + b, 0);

export function calcularDocumento(entrada: ItemEntrada[], moneda = 'PYG'): CalculoDocumento {
  if (!entrada.length) throw new Error('El documento debe tener al menos un ítem');
  const dec = moneda === 'PYG' ? 0 : 2;

  const items: ItemCalculado[] = entrada.map((it) => {
    if (it.cantidad <= 0) throw new Error(`Cantidad inválida en "${it.descripcion}"`);
    if (it.precioUnitario < 0) throw new Error(`Precio inválido en "${it.descripcion}"`);
    const desc = it.descuentoUnitario ?? 0;
    if (desc < 0 || desc > it.precioUnitario) throw new Error(`Descuento inválido en "${it.descripcion}"`);

    const totalBruto = redondear(it.precioUnitario * it.cantidad, dec);
    const totalOperacion = redondear((it.precioUnitario - desc) * it.cantidad, dec);
    const gravado = it.tasaIva > 0;
    const baseGravada = gravado ? redondear(totalOperacion / (1 + it.tasaIva / 100), 8) : 0;
    const liquidacionIva = gravado ? redondear(baseGravada * (it.tasaIva / 100), 8) : 0;

    return {
      ...it,
      descuentoUnitario: desc,
      porcentajeDescuento: it.precioUnitario > 0 ? redondear((desc * 100) / it.precioUnitario, 8) : 0,
      afectacionIva: gravado ? 1 : 3,
      proporcionIva: gravado ? 100 : 0,
      totalBruto,
      totalOperacion,
      baseGravada,
      liquidacionIva,
      baseExenta: 0,
    };
  });

  const de = (tasa: number) => items.filter((i) => i.afectacionIva === 1 && i.tasaIva === tasa);
  const iva5 = redondear(suma(de(5).map((i) => i.liquidacionIva)), dec);
  const iva10 = redondear(suma(de(10).map((i) => i.liquidacionIva)), dec);
  const baseGravada5 = redondear(suma(de(5).map((i) => i.baseGravada)), dec);
  const baseGravada10 = redondear(suma(de(10).map((i) => i.baseGravada)), dec);
  const totalOperacion = redondear(suma(items.map((i) => i.totalOperacion)), dec);

  return {
    moneda,
    decimales: dec,
    items,
    totales: {
      subExento: redondear(suma(items.filter((i) => i.afectacionIva === 3).map((i) => i.totalOperacion)), dec),
      subExonerado: 0,
      sub5: redondear(suma(de(5).map((i) => i.totalOperacion)), dec),
      sub10: redondear(suma(de(10).map((i) => i.totalOperacion)), dec),
      totalOperacion,
      totalDescuento: redondear(suma(items.map((i) => i.descuentoUnitario * i.cantidad)), dec),
      totalGeneral: totalOperacion,
      iva5,
      iva10,
      totalIva: redondear(iva5 + iva10, dec),
      baseGravada5,
      baseGravada10,
      totalBaseGravada: redondear(baseGravada5 + baseGravada10, dec),
    },
  };
}

/** Número a texto sin notación exponencial ni ceros sobrantes. */
export function num(n: number, maxDec = 8): string {
  const s = redondear(n, maxDec).toFixed(maxDec);
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}
