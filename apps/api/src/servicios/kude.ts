import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import type { CalculoDocumento } from '../sifen/calculos.js';
import { cdcLegible } from '../sifen/cdc.js';
import { CONDICION_OPERACION, TIPOS_DOCUMENTO } from '../sifen/constantes.js';

/** Opciones de diseño de una plantilla (sin código). */
export interface DisenoKude {
  formato: 'A4' | 'TICKET';
  fuente: 'Helvetica' | 'Times' | 'Courier';
  colorPrincipal: string;
  logo?: Buffer | null;
  textoEncabezado?: string | null;
  textoPie?: string | null;
  mostrarCodigo: boolean;
  mostrarDescuento: boolean;
  mostrarActividad: boolean;
}

export const DISENO_POR_DEFECTO: DisenoKude = {
  formato: 'A4',
  fuente: 'Helvetica',
  colorPrincipal: '#0f766e',
  mostrarCodigo: true,
  mostrarDescuento: true,
  mostrarActividad: true,
};

/** Lo mínimo de un documento que necesita el KuDE. */
export interface DocumentoKude {
  tipoDocumento: number;
  numeroCompleto: string;
  cdc: string;
  fechaEmision: Date;
  moneda: string;
  estado: string;
  qrUrl: string;
  datosJson: string;
}

/** "Plazo: 30 días · Vence: 24/12/2026" para facturas a crédito. */
export function textoCredito(d: Pick<Datos, 'condicion' | 'plazoCredito' | 'vencimiento'>): string {
  if (d.condicion !== 2) return '';
  const partes = [`Plazo: ${d.plazoCredito || '30 días'}`];
  if (d.vencimiento) partes.push(`Vence: ${d.vencimiento.split('-').reverse().join('/')}`);
  return partes.join('  ·  ');
}

interface Datos {
  emisor: Record<string, string | number>;
  receptor: Record<string, string | number | boolean | null>;
  calculo: CalculoDocumento;
  timbrado: { numero: string; fechaInicio: string };
  condicion: 1 | 2;
  /** Crédito: texto del plazo (dPlazoCre), días y vencimiento AAAA-MM-DD */
  plazoCredito?: string;
  plazoDias?: number;
  vencimiento?: string;
  tipoCambio?: number;
  notaCredito?: { motivo: number; motivoDesc: string; cdcAsociado?: string | null; impreso?: { timbrado: string } | null; numeroAsociado?: string; fechaAsociado?: string };
  remision?: {
    motivoDesc: string;
    responsableDesc: string;
    modalidadDesc?: string;
    fleteDesc?: string;
    kmRecorridos?: number;
    cdcAsociado?: string | null;
    numeroAsociado?: string;
    traslado: {
      tipoTransporte: number;
      fechaInicio: string;
      fechaFin: string;
      salida: { direccion: string; numeroCasa?: string | null; ciudadDesc: string; departamentoDesc: string };
      entrega: { direccion: string; numeroCasa?: string | null; ciudadDesc: string; departamentoDesc: string };
      vehiculo: { tipo: string; marca: string; tipoIdentificacion: number; numero: string };
      transportista: {
        nombre: string; contribuyente: boolean; ruc?: string | null; dv?: number | null; numeroDocumento?: string | null;
        domicilioFiscal: string; chofer: { nombre: string; documento: string; direccion: string };
      };
    };
  };
}

const FUENTES = {
  Helvetica: { n: 'Helvetica', b: 'Helvetica-Bold' },
  Times: { n: 'Times-Roman', b: 'Times-Bold' },
  Courier: { n: 'Courier', b: 'Courier-Bold' },
} as const;

const LEYENDA_XML = 'ESTE DOCUMENTO ES UNA REPRESENTACIÓN GRÁFICA DE UN DOCUMENTO ELECTRÓNICO (XML)';
const LEYENDA_72H =
  'Si su documento electrónico presenta algún error, podrá solicitar la modificación dentro de las 72 horas siguientes de la emisión de este comprobante.';

function contexto(doc: DocumentoKude) {
  const datos = JSON.parse(doc.datosJson) as Datos;
  const c = datos.calculo;
  const test = doc.qrUrl.includes('consultas-test');
  return {
    datos,
    titulo: (TIPOS_DOCUMENTO[doc.tipoDocumento] ?? 'Documento electrónico').toUpperCase(),
    urlConsulta: test ? 'https://ekuatia.set.gov.py/consultas-test/' : 'https://ekuatia.set.gov.py/consultas/',
    fmt: new Intl.NumberFormat('es-PY', { minimumFractionDigits: c.decimales, maximumFractionDigits: c.decimales }),
    fmtCant: new Intl.NumberFormat('es-PY', { maximumFractionDigits: 4 }),
    fecha: new Intl.DateTimeFormat('es-PY', { timeZone: 'America/Asuncion', dateStyle: 'short', timeStyle: 'medium' }),
  };
}

function color(hex: string) {
  return /^#[0-9a-f]{6}$/i.test(hex) ? hex : DISENO_POR_DEFECTO.colorPrincipal;
}

/** Brillo relativo (0 = negro, 1 = blanco) de un color #rrggbb. */
function brillo(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}
const esClaro = (hex: string) => brillo(hex) > 0.6;
/** Color para texto: si el de la plantilla es muy claro, se oscurece para que se lea sobre blanco. */
function legible(hex: string) {
  if (!esClaro(hex)) return hex;
  const k = 0.6 / brillo(hex) * 0.55;
  return '#' + [1, 3, 5].map((i) => Math.round(parseInt(hex.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('');
}

function terminar(pdf: PDFKit.PDFDocument): Promise<Buffer> {
  const chunks: Buffer[] = [];
  pdf.on('data', (b: Buffer) => chunks.push(b));
  const fin = new Promise<Buffer>((res) => pdf.on('end', () => res(Buffer.concat(chunks))));
  pdf.end();
  return fin;
}

/** KuDE: representación gráfica (PDF) del documento electrónico, según la plantilla. */
export async function generarKude(doc: DocumentoKude, diseno: DisenoKude = DISENO_POR_DEFECTO): Promise<Buffer> {
  return diseno.formato === 'TICKET' ? ticket(doc, diseno) : a4(doc, diseno);
}

// ------------------------------------------------------------------ A4
async function a4(doc: DocumentoKude, d: DisenoKude): Promise<Buffer> {
  const { datos, titulo, urlConsulta, fmt, fmtCant, fecha } = contexto(doc);
  const { emisor: e, receptor: r, calculo: c } = datos;
  const F = FUENTES[d.fuente] ?? FUENTES.Helvetica;
  const col = color(d.colorPrincipal);
  const colT = legible(col);
  const qr = await QRCode.toBuffer(doc.qrUrl, { margin: 0, width: 220 });

  const pdf = new PDFDocument({ size: 'A4', margin: 36 });
  const W = pdf.page.width - 72;
  const x0 = 36;

  // Encabezado: [logo] emisor | timbrado
  const altoEnc = 108;
  pdf.rect(x0, 36, W, altoEnc).lineWidth(1).stroke(col);
  let xE = x0 + 10;
  if (d.logo) {
    try {
      pdf.image(d.logo, xE, 44, { fit: [80, 80], valign: 'center' });
      xE += 90;
    } catch {
      /* logo inválido: se omite */
    }
  }
  const wE = x0 + W * 0.6 - xE;
  pdf.font(F.b).fontSize(13).fillColor(colT).text(String(e.razonSocial), xE, 46, { width: wE });
  pdf.font(F.n).fontSize(8.5).fillColor('#000');
  if (d.mostrarActividad) pdf.text(String(e.actividadDesc), { width: wE });
  pdf.text(`${e.direccion} ${e.numeroCasa !== '0' ? e.numeroCasa : ''} - ${e.ciudadDesc}`, { width: wE })
    .text(`Tel: ${e.telefono}  ·  ${e.email}`, { width: wE });
  if (d.textoEncabezado) pdf.text(d.textoEncabezado, { width: wE });

  const xT = x0 + W * 0.63;
  pdf.moveTo(xT - 8, 36).lineTo(xT - 8, 36 + altoEnc).stroke(col);
  pdf.font(F.n).fontSize(9).fillColor('#000')
    .text(`RUC: ${e.ruc}-${e.dv}`, xT, 46)
    .text(`Timbrado N°: ${datos.timbrado.numero}`)
    .text(`Inicio de vigencia: ${new Date(datos.timbrado.fechaInicio).toLocaleDateString('es-PY', { timeZone: 'UTC' })}`);
  pdf.font(F.b).fontSize(11).fillColor(colT).text(titulo, xT, 98, { width: x0 + W - xT - 6 })
    .fillColor('#000').fontSize(10).text(`N° ${doc.numeroCompleto}`);

  // Datos de la operación
  let y = 36 + altoEnc + 10;
  const nc = datos.notaCredito;
  const nr = datos.remision;
  const asociado = nc ? { numero: nc.numeroAsociado, fecha: nc.fechaAsociado, cdc: nc.cdcAsociado, timbrado: nc.impreso?.timbrado } : nr?.cdcAsociado ? { numero: nr.numeroAsociado, fecha: undefined, cdc: nr.cdcAsociado, timbrado: undefined } : null;
  const altoOpe = asociado ? 82 : 58;
  pdf.rect(x0, y, W, altoOpe).stroke('#bbb');
  pdf.font(F.n).fontSize(8.5).fillColor('#000');
  const recDoc = r.contribuyente ? `RUC: ${r.ruc}-${r.dv}` : `Documento: ${r.numeroDocumento ?? '0'}`;
  pdf.text(`Fecha de emisión: ${fecha.format(doc.fechaEmision)}`, x0 + 10, y + 8, { width: W / 2 - 20 });
  if (nr) {
    pdf.text(`Motivo del traslado: ${nr.motivoDesc}`, { width: W / 2 - 20 }).text(`Responsable de la emisión: ${nr.responsableDesc}`, { width: W / 2 - 20 });
  } else {
    pdf.text(nc ? `Motivo: ${nc.motivoDesc}` : `Condición de venta: ${CONDICION_OPERACION[datos.condicion]}`, { width: W / 2 - 20 });
    if (!nc && datos.condicion === 2) pdf.font(F.b).text(textoCredito(datos), { width: W / 2 - 20 }).font(F.n);
    pdf.text(`Moneda: ${doc.moneda}${datos.tipoCambio ? `  ·  Tipo de cambio: ${new Intl.NumberFormat('es-PY').format(Number(datos.tipoCambio))}` : ''}`, { width: W / 2 - 20 });
  }
  pdf.text(`${nr ? 'Destinatario' : 'Nombre o razón social'}: ${r.razonSocial}`, x0 + W / 2, y + 8, { width: W / 2 - 10 })
    .text(recDoc)
    .text(nr && r.direccion ? `Dirección: ${r.direccion} ${r.numeroCasa ?? ''}` : r.email ? `Correo: ${r.email}` : '', { width: W / 2 - 10 });
  if (asociado) {
    // Documento asociado (la factura que se acredita o que origina el traslado)
    pdf.moveTo(x0 + 10, y + 52).lineTo(x0 + W - 10, y + 52).lineWidth(0.4).stroke('#ddd');
    pdf.font(F.b).fontSize(8.5).text('Documento asociado: ', x0 + 10, y + 58, { continued: true })
      .font(F.n).text(`Factura ${asociado.cdc ? 'electrónica' : 'impresa'} N° ${asociado.numero ?? ''}${asociado.fecha ? ` del ${fechaAsociado(asociado.fecha)}` : ''}  ·  ${asociado.cdc ? `CDC: ${cdcLegible(asociado.cdc)}` : `Timbrado N° ${asociado.timbrado ?? ''}`}`);
  }

  // Tabla de ítems: columnas según la plantilla, separadas por líneas verticales
  // que bajan hasta los totales (como el KuDE impreso tradicional).
  y += altoOpe + 10;
  type Col = { t: string; w: number; a: 'left' | 'right'; v: (it: CalculoDocumento['items'][number]) => string };
  // La nota de remisión solo lleva productos y cantidades
  const todas: (Col & { si?: boolean })[] = nr ? [
    { t: 'Código', w: 12, a: 'left', v: (it) => it.codigo, si: d.mostrarCodigo },
    { t: 'Descripción', w: 70, a: 'left', v: (it) => conBarras(it) },
    { t: 'Unidad', w: 8, a: 'left', v: () => 'UNI' },
    { t: 'Cantidad', w: 10, a: 'right', v: (it) => fmtCant.format(it.cantidad) },
  ] : [
    { t: 'Código', w: 9, a: 'left', v: (it) => it.codigo, si: d.mostrarCodigo },
    { t: 'Descripción', w: 31, a: 'left', v: (it) => conBarras(it) },
    { t: 'Cantidad', w: 8, a: 'right', v: (it) => fmtCant.format(it.cantidad) },
    { t: 'Precio unitario', w: 12, a: 'right', v: (it) => fmt.format(it.precioUnitario) },
    { t: 'Descuento', w: 9, a: 'right', v: (it) => fmt.format(it.descuentoUnitario), si: d.mostrarDescuento },
    { t: 'Exentas', w: 10, a: 'right', v: (it) => (it.tasaIva === 0 ? fmt.format(it.totalOperacion) : fmt.format(0)) },
    { t: '5%', w: 10, a: 'right', v: (it) => (it.tasaIva === 5 ? fmt.format(it.totalOperacion) : fmt.format(0)) },
    { t: '10%', w: 11, a: 'right', v: (it) => (it.tasaIva === 10 ? fmt.format(it.totalOperacion) : fmt.format(0)) },
  ];
  const cols = todas.filter((x) => x.si !== false);
  const suma = cols.reduce((a, x) => a + x.w, 0);
  // Posición x de cada columna (y el borde derecho al final)
  const xs = [x0];
  for (const cc of cols) xs.push(xs[xs.length - 1] + (cc.w / suma) * W);
  const fila = (vals: string[], yy: number, bold = false) => {
    pdf.font(bold ? F.b : F.n).fontSize(7.8);
    let alto = 0;
    vals.forEach((v, i) => {
      const w = xs[i + 1] - xs[i];
      pdf.text(v, xs[i] + 3, yy, { width: w - 6, align: cols[i].a });
      alto = Math.max(alto, pdf.heightOfString(v, { width: w - 6 }));
    });
    return yy + alto + 4;
  };
  const verticales = (desde: number, hasta: number, indices = xs.map((_, i) => i)) => {
    for (const i of indices) pdf.moveTo(xs[i], desde).lineTo(xs[i], hasta).lineWidth(0.6).stroke('#555');
  };

  // Alturas fijas de totales y pie: la tabla ocupa el espacio que queda en la página
  const fondo = pdf.page.height - 36;
  const extranjera = doc.moneda !== 'PYG' && Number(datos.tipoCambio) > 0;
  const altoTotales = nr ? 118 : 12 * (extranjera ? 4 : 3) + 10;
  const altoPie = 120 + (d.textoPie ? 22 : 0);
  const finTablaUltima = fondo - altoPie - 8 - altoTotales;

  const encabezadoTabla = (yy: number) => {
    const altoEncab = 16;
    pdf.rect(x0, yy, W, altoEncab).fill(col);
    pdf.fillColor(esClaro(col) ? '#000' : '#fff');
    fila(cols.map((x) => x.t), yy + 4.5, true);
    pdf.fillColor('#000');
    return yy + altoEncab;
  };
  let inicioTabla = y;
  y = encabezadoTabla(y) + 4;
  pdf.font(F.n).fontSize(7.8);
  const filas = c.items.map((it) => {
    const valores = cols.map((x) => x.v(it));
    return { valores, alto: Math.max(...valores.map((v, i) => pdf.heightOfString(v, { width: xs[i + 1] - xs[i] - 6 }))) + 4 };
  });
  // Lo que falta imprimir desde cada fila: si entra con los totales, esta es la última página
  const resto = filas.map((_, i) => filas.slice(i).reduce((a, f) => a + f.alto, 0));
  for (const [i, { valores, alto: altoFila }] of filas.entries()) {
    // Página intermedia: se llena hasta abajo, pero el último ítem siempre acompaña a los totales
    const limite = y + resto[i] <= finTablaUltima || i === filas.length - 1 ? finTablaUltima : fondo;
    if (y + altoFila > limite) {
      // Se corta la tabla a fin de página y continúa en la siguiente
      pdf.rect(x0, inicioTabla, W, fondo - inicioTabla).lineWidth(0.8).stroke('#555');
      verticales(inicioTabla, fondo);
      pdf.addPage();
      inicioTabla = 36;
      y = encabezadoTabla(36) + 4;
    }
    y = fila(valores, y);
  }
  if (y > finTablaUltima) {
    // Los últimos ítems ocuparon el lugar de los totales: totales y pie van en otra página
    pdf.rect(x0, inicioTabla, W, fondo - inicioTabla).lineWidth(0.8).stroke('#555');
    verticales(inicioTabla, fondo);
    pdf.addPage();
    inicioTabla = 36;
    encabezadoTabla(36);
  }
  // Cierre de la tabla: líneas verticales hasta los totales
  pdf.rect(x0, inicioTabla, W, finTablaUltima - inicioTabla).lineWidth(0.8).stroke('#555');
  verticales(inicioTabla, finTablaUltima);

  if (nr) {
    // Remisión: en lugar de totales, los datos del traslado
    y = finTablaUltima;
    const tr = nr.traslado;
    const dia = (s: string) => new Date(s).toLocaleDateString('es-PY', { timeZone: 'UTC' });
    const lugar = (l: typeof tr.salida) => `${l.direccion} ${l.numeroCasa && l.numeroCasa !== '0' ? l.numeroCasa : ''} - ${l.ciudadDesc} (${l.departamentoDesc})`;
    pdf.rect(x0, y, W, altoTotales).fillAndStroke('#f2f4f5', '#555');
    const par = (etq: string, txt: string, xx: number, yy: number, w: number) =>
      pdf.fillColor('#000').font(F.b).fontSize(7.8).text(`${etq}: `, xx, yy, { width: w, continued: true }).font(F.n).text(txt);
    const mitad = W / 2 - 10;
    const x2 = x0 + W / 2 + 4;
    pdf.font(F.b).fontSize(8.5).fillColor(colT).text('DATOS DEL TRASLADO', x0 + 6, y + 6);
    let yy = y + 20;
    par('Inicio', `${dia(tr.fechaInicio)}   Fin: ${dia(tr.fechaFin)}   Km: ${nr.kmRecorridos ?? '-'}`, x0 + 6, yy, mitad);
    par('Transporte', `${tr.tipoTransporte === 1 ? 'Propio' : 'Tercero'} · ${nr.modalidadDesc ?? ''}`, x2, yy, mitad);
    yy += 13;
    par('Salida', lugar(tr.salida), x0 + 6, yy, mitad);
    par('Flete a cargo de', nr.fleteDesc ?? '', x2, yy, mitad);
    yy += 22;
    par('Entrega', lugar(tr.entrega), x0 + 6, yy, mitad);
    par('Vehículo', `${tr.vehiculo.tipo} ${tr.vehiculo.marca} · ${tr.vehiculo.tipoIdentificacion === 2 ? 'Matrícula' : 'Identificación'} ${tr.vehiculo.numero}`, x2, yy, mitad);
    yy += 22;
    const t2 = tr.transportista;
    par('Transportista', `${t2.nombre} · ${t2.contribuyente ? `RUC ${t2.ruc}-${t2.dv}` : `Doc. ${t2.numeroDocumento}`}`, x0 + 6, yy, mitad);
    par('Chofer', `${t2.chofer.nombre} · Doc. ${t2.chofer.documento}`, x2, yy, mitad);
    yy += 13;
    par('Domicilio fiscal', t2.domicilioFiscal, x0 + 6, yy, mitad);
    par('Dirección del chofer', t2.chofer.direccion, x2, yy, mitad);
  } else {
  // Totales, con los subtotales alineados bajo Exentas / 5% / 10%
  const t = c.totales;
  y = finTablaUltima;
  const n = cols.length;
  const iEx = n - 3;
  pdf.rect(x0, y, W, altoTotales).fillAndStroke('#f2f4f5', '#555');
  pdf.fillColor('#000');
  const yT = y + 5;
  const celda = (txt: string, i: number, yy: number, bold = false) =>
    pdf.font(bold ? F.b : F.n).fontSize(8).text(txt, xs[i] + 3, yy, { width: xs[i + 1] - xs[i] - 6, align: 'right' });
  const etiqueta = (txt: string, yy: number) => pdf.font(F.b).fontSize(8).text(txt, x0 + 6, yy, { width: xs[iEx] - x0 - 10 });
  etiqueta('SUBTOTAL', yT);
  celda(fmt.format(t.subExento), iEx, yT);
  celda(fmt.format(t.sub5), iEx + 1, yT);
  celda(fmt.format(t.sub10), iEx + 2, yT);
  verticales(y, y + 16, [iEx, iEx + 1, iEx + 2]);
  pdf.moveTo(x0, y + 16).lineTo(x0 + W, y + 16).lineWidth(0.4).stroke('#999');
  etiqueta(`TOTAL DE LA OPERACIÓN (${doc.moneda})`, yT + 14);
  pdf.fillColor(colT);
  celda(fmt.format(t.totalGeneral), n - 1, yT + 14, true);
  pdf.fillColor('#000');
  let yL = yT + 26;
  if (extranjera) {
    etiqueta('TOTAL EN GUARANÍES', yL);
    celda(new Intl.NumberFormat('es-PY').format(Math.round(t.totalGeneral * Number(datos.tipoCambio))), n - 1, yL, true);
    yL += 12;
  }
  etiqueta('LIQUIDACIÓN IVA', yL);
  pdf.font(F.n).fontSize(8).text(
    `5%: ${fmt.format(t.iva5)}        10%: ${fmt.format(t.iva10)}        TOTAL IVA: ${fmt.format(t.totalIva)}`,
    xs[iEx] - 160, yL, { width: x0 + W - (xs[iEx] - 160) - 3, align: 'right' },
  );
  }

  // Pie: QR + CDC + textos
  y = fondo - altoPie;
  pdf.rect(x0, y, W, altoPie).lineWidth(0.8).stroke('#555');
  y += 8;
  pdf.image(qr, x0 + 10, y, { width: 100 });
  pdf.font(F.n).fontSize(8.5).fillColor('#000')
    .text('Consulte la validez de este documento electrónico con el número de CDC impreso abajo en:', x0 + 125, y + 4, { width: W - 135 })
    .fillColor('#0645ad').text(urlConsulta, { link: urlConsulta })
    .fillColor('#000').moveDown(0.6)
    .font(F.b).fontSize(10.5).text(`CDC: ${cdcLegible(doc.cdc)}`)
    .moveDown(0.6).font(F.n).fontSize(7.5)
    .text(LEYENDA_XML, { width: W - 135 })
    .text(LEYENDA_72H, { width: W - 135 });
  if (d.textoPie) {
    pdf.moveDown(0.8).font(F.b).fontSize(9).fillColor(colT).text(d.textoPie, x0, y + 106, { width: W, align: 'center' });
  }

  if (doc.estado === 'cancelado') {
    pdf.save().rotate(-30, { origin: [300, 400] }).fontSize(70).fillColor('#d33', 0.25).text('CANCELADO', 80, 380).restore();
  }
  return terminar(pdf);
}

// ------------------------------------------------------------------ Ticket 80 mm
const ANCHO_TICKET = 226; // 80 mm

async function ticket(doc: DocumentoKude, d: DisenoKude): Promise<Buffer> {
  const qr = await QRCode.toBuffer(doc.qrUrl, { margin: 0, width: 300 });
  // pdfkit necesita el alto de la página antes de dibujar: 1ª pasada para medir, 2ª con el alto exacto
  const medida = dibujarTicket(doc, d, qr, 20000);
  const alto = medida.altoUsado;
  medida.pdf.end();
  return terminar(dibujarTicket(doc, d, qr, alto).pdf);
}

function dibujarTicket(doc: DocumentoKude, d: DisenoKude, qr: Buffer, alto: number) {
  const { datos, titulo, urlConsulta, fmt, fmtCant, fecha } = contexto(doc);
  const { emisor: e, receptor: r, calculo: c } = datos;
  const F = FUENTES[d.fuente] ?? FUENTES.Helvetica;
  const colT = legible(color(d.colorPrincipal));
  const ANCHO = ANCHO_TICKET;
  const M = 10;
  const W = ANCHO - M * 2;
  const pdf = new PDFDocument({ size: [ANCHO, alto], margin: M, autoFirstPage: true });

  const centro = (txt: string, size: number, bold = false, c2 = '#000') =>
    pdf.font(bold ? F.b : F.n).fontSize(size).fillColor(c2).text(txt, M, pdf.y, { width: W, align: 'center' });
  const linea = () => {
    pdf.moveDown(0.3);
    pdf.moveTo(M, pdf.y).lineTo(ANCHO - M, pdf.y).dash(2, { space: 2 }).stroke('#888').undash();
    pdf.moveDown(0.4);
  };
  const par = (izq: string, der: string, bold = false) => {
    const y = pdf.y;
    pdf.font(bold ? F.b : F.n).fontSize(bold ? 9 : 7.5).fillColor('#000');
    pdf.text(izq, M, y, { width: W * 0.55 });
    const y2 = pdf.y;
    pdf.text(der, M + W * 0.45, y, { width: W * 0.55, align: 'right' });
    pdf.y = Math.max(y2, pdf.y);
  };

  pdf.y = M;
  if (d.logo) {
    try {
      // openImage existe en pdfkit pero no está en sus tipos
      const img = (pdf as unknown as { openImage(src: Buffer): { width: number; height: number } }).openImage(d.logo);
      const escala = Math.min(1, 120 / img.width, 60 / img.height);
      const w = img.width * escala;
      const h = img.height * escala;
      pdf.image(d.logo, (ANCHO - w) / 2, M, { width: w, height: h });
      pdf.y = M + h + 6;
    } catch {
      /* logo inválido: se omite */
    }
  }
  centro(String(e.razonSocial), 10, true, colT);
  if (d.mostrarActividad) centro(String(e.actividadDesc), 6.5);
  centro(`${e.direccion} ${e.numeroCasa !== '0' ? e.numeroCasa : ''} - ${e.ciudadDesc}`, 6.5);
  centro(`Tel: ${e.telefono}`, 6.5);
  if (d.textoEncabezado) centro(d.textoEncabezado, 6.5);
  centro(`RUC: ${e.ruc}-${e.dv}`, 8, true);
  centro(`Timbrado N° ${datos.timbrado.numero} · Vigencia desde ${new Date(datos.timbrado.fechaInicio).toLocaleDateString('es-PY', { timeZone: 'UTC' })}`, 6.5);
  linea();
  centro(titulo, 9, true, colT);
  centro(`N° ${doc.numeroCompleto}`, 9, true);
  centro(`${fecha.format(doc.fechaEmision)} · ${datos.notaCredito ? datos.notaCredito.motivoDesc : CONDICION_OPERACION[datos.condicion]} · ${doc.moneda}`, 6.5);
  if (!datos.notaCredito && datos.condicion === 2) centro(textoCredito(datos), 6.5, true);
  if (datos.notaCredito) {
    centro(`Documento asociado: Factura N° ${datos.notaCredito.numeroAsociado ?? ''}`, 6.5);
    centro(datos.notaCredito.cdcAsociado ? `CDC: ${cdcLegible(datos.notaCredito.cdcAsociado)}` : `Factura impresa · Timbrado N° ${datos.notaCredito.impreso?.timbrado ?? ''}`, 6);
  }
  linea();
  pdf.font(F.n).fontSize(7).fillColor('#000')
    .text(`Cliente: ${r.razonSocial}`, M, pdf.y, { width: W })
    .text(r.contribuyente ? `RUC: ${r.ruc}-${r.dv}` : `Documento: ${r.numeroDocumento ?? '0'}`, { width: W });
  linea();

  const nr = datos.remision;
  for (const it of c.items) {
    pdf.font(F.n).fontSize(7).fillColor('#000')
      .text(`${d.mostrarCodigo ? `[${it.codigo}] ` : ''}${conBarras(it)}`, M, pdf.y, { width: W });
    if (nr) {
      par('Cantidad', fmtCant.format(it.cantidad));
    } else {
      const detalle = `${fmtCant.format(it.cantidad)} x ${fmt.format(it.precioUnitario)}` +
        (d.mostrarDescuento && it.descuentoUnitario > 0 ? ` - desc. ${fmt.format(it.descuentoUnitario)}` : '') +
        ` · ${it.tasaIva ? `IVA ${it.tasaIva}%` : 'Exenta'}`;
      par(detalle, fmt.format(it.totalOperacion));
    }
    pdf.moveDown(0.2);
  }
  linea();
  if (nr) {
    // Remisión: datos del traslado en lugar de totales
    const tr = nr.traslado;
    const dia = (s: string) => new Date(s).toLocaleDateString('es-PY', { timeZone: 'UTC' });
    pdf.font(F.n).fontSize(6.5).fillColor('#000');
    for (const txt of [
      `Motivo: ${nr.motivoDesc}`,
      `Traslado: ${dia(tr.fechaInicio)} al ${dia(tr.fechaFin)} · ${nr.kmRecorridos ?? '-'} km`,
      `Salida: ${tr.salida.direccion} - ${tr.salida.ciudadDesc}`,
      `Entrega: ${tr.entrega.direccion} - ${tr.entrega.ciudadDesc}`,
      `Vehículo: ${tr.vehiculo.tipo} ${tr.vehiculo.marca} ${tr.vehiculo.numero}`,
      `Transportista: ${tr.transportista.nombre}`,
      `Chofer: ${tr.transportista.chofer.nombre} (${tr.transportista.chofer.documento})`,
    ]) pdf.text(txt, M, pdf.y, { width: W });
    linea();
  } else {
  const t = c.totales;
  par('Exentas', fmt.format(t.subExento));
  par('Gravadas 5%', fmt.format(t.sub5));
  par('Gravadas 10%', fmt.format(t.sub10));
  par('IVA 5%', fmt.format(t.iva5));
  par('IVA 10%', fmt.format(t.iva10));
  par('Total IVA', fmt.format(t.totalIva));
  pdf.moveDown(0.3);
  par(`TOTAL ${doc.moneda}`, fmt.format(t.totalGeneral), true);
  linea();
  }

  const yQr = pdf.y;
  pdf.image(qr, (ANCHO - 110) / 2, yQr, { width: 110, height: 110 });
  pdf.y = yQr + 114;
  centro('Consulte la validez con el CDC en:', 6.5);
  centro(urlConsulta, 6.5, false, '#0645ad');
  centro(`CDC: ${cdcLegible(doc.cdc)}`, 7, true);
  pdf.moveDown(0.3);
  centro(LEYENDA_XML, 5.5);
  centro(LEYENDA_72H, 5.5);
  if (d.textoPie) {
    pdf.moveDown(0.5);
    centro(d.textoPie, 8, true, colT);
  }
  // Holgura para que la última línea no salte a una segunda página
  const altoUsado = Math.ceil(pdf.y + M + 12);
  if (doc.estado === 'cancelado') {
    const yC = Math.min(200, altoUsado / 2);
    pdf.save().rotate(-35, { origin: [ANCHO / 2, yC] }).fontSize(30).fillColor('#d33', 0.3).text('CANCELADO', 20, yC, { lineBreak: false }).restore();
  }
  return { pdf, altoUsado };
}

/** Descripción del ítem con su código de barras, si tiene. */
function conBarras(it: { descripcion: string; codigoBarras?: string | null }): string {
  return it.codigoBarras ? `${it.descripcion} (CB ${it.codigoBarras})` : it.descripcion;
}

/** Fecha del documento asociado: "AAAA-MM-DD" (factura impresa o externa) o fecha y hora completas. */
function fechaAsociado(f: string | Date): string {
  if (typeof f === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(f)) return f.split('-').reverse().join('/');
  return new Date(f).toLocaleDateString('es-PY', { timeZone: 'America/Asuncion' });
}
