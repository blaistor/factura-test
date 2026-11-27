import { create } from 'xmlbuilder2';
import type { CalculoDocumento } from './calculos.js';
import { num } from './calculos.js';
import {
  AFECTACION_IVA,
  CONDICION_OPERACION,
  MONEDAS,
  SIFEN_NS,
  SIFEN_SCHEMA_LOCATION,
  SIFEN_VERSION,
  TIPOS_DOC_IDENTIDAD, PAISES, TIPOS_IMPUESTO, TIPOS_PAGO, DENOMINACIONES_TARJETA,
  TIPOS_DOCUMENTO,
  TIPOS_TRANSACCION,
  UNIDADES_MEDIDA,
} from './constantes.js';
import { fechaHoraSifen, fechaSifen } from './fechas.js';

export interface Emisor {
  ruc: string;
  dv: number;
  tipoContribuyente: number;
  tipoRegimen?: number | null;
  razonSocial: string;
  nombreFantasia?: string | null;
  direccion: string;
  numeroCasa: string;
  departamentoCodigo: number;
  departamentoDesc: string;
  ciudadCodigo: number;
  ciudadDesc: string;
  telefono: string;
  email: string;
  actividadCodigo: string;
  actividadDesc: string;
  /** JSON [{codigo, descripcion}] con las actividades además de la principal */
  actividadesSecundarias?: string | null;
  /** iTImp: 1 IVA (por defecto), 5 IVA - Renta */
  tipoImpuesto?: number | null;
}

export interface ActividadEconomica {
  codigo: string;
  descripcion: string;
}

/** Todas las actividades económicas del emisor: la principal primero (máximo 9, D2.1 gActEco). */
export function actividadesDe(e: Pick<Emisor, "actividadCodigo" | "actividadDesc" | "actividadesSecundarias">): ActividadEconomica[] {
  let extra: ActividadEconomica[] = [];
  try {
    const v = JSON.parse(e.actividadesSecundarias || "[]");
    if (Array.isArray(v)) extra = v.filter((a) => a && a.codigo && a.descripcion).map((a) => ({ codigo: String(a.codigo), descripcion: String(a.descripcion) }));
  } catch {
    /* dato inválido: solo la principal */
  }
  const todas = [{ codigo: String(e.actividadCodigo), descripcion: String(e.actividadDesc) }, ...extra];
  return todas.filter((a, i) => todas.findIndex((b) => b.codigo === a.codigo) === i).slice(0, 9);
}

export interface Receptor {
  contribuyente: boolean;
  tipoOperacion: number; // 1 B2B, 2 B2C, 3 B2G, 4 B2F
  tipoContribuyente?: number | null;
  ruc?: string | null;
  dv?: number | null;
  tipoDocIdentidad?: number | null;
  numeroDocumento?: string | null;
  razonSocial: string;
  nombreFantasia?: string | null; // dNomFanRec
  direccion?: string | null;
  numeroCasa?: string | null;
  email?: string | null;
  pais?: string | null; // ISO alfa-3, por defecto PRY
  // Ubicación (obligatoria con la dirección en la nota de remisión)
  departamentoCodigo?: number | null;
  departamentoDesc?: string | null;
  ciudadCodigo?: number | null;
  ciudadDesc?: string | null;
  distritoCodigo?: number | null; // cDisRec
  distritoDesc?: string | null;
}

/** Pago al contado (gPaConEIni). Por defecto efectivo. */
export interface PagoContado {
  tipo: 1 | 2 | 3 | 4 | 5;
  tarjeta?: { denominacion: number; descripcion?: string | null; forma: 1 | 2 | 9; autorizacion?: string | null } | null;
  cheque?: { numero: string; banco: string } | null;
}

export interface DatosFactura {
  cdc: string;
  codigoSeguridad: string;
  fechaEmision: Date;
  fechaFirma: Date;
  timbrado: { numero: string; fechaInicio: Date; establecimiento: string; puntoExpedicion: string };
  numero: number;
  emisor: Emisor;
  receptor: Receptor;
  tipoTransaccion: number;
  condicion: 1 | 2;
  plazoCredito?: string;
  pago?: PagoContado | null;
  tipoCambio?: number;
  calculo: CalculoDocumento;
  infoAdicional?: string;
  /** 1 = factura (por defecto), 5 = nota de crédito */
  tipoDocumento?: 1 | 5 | 7;
  /** Solo nota de crédito: motivo (iMotEmi) y CDC del documento que se acredita */
  notaCredito?: { motivo: number; cdcAsociado?: string | null; impreso?: DocumentoImpreso | null };
  /** Solo nota de remisión: motivo, responsable y datos del traslado */
  remision?: DatosRemision;
}

/** Factura impresa (preimpresa, no electrónica) asociada a una nota de crédito: H002 = 2. */
export interface DocumentoImpreso {
  timbrado: string; // 8 dígitos
  establecimiento: string; // 3 dígitos
  puntoExpedicion: string; // 3 dígitos
  numero: number; // hasta 7 dígitos
  fecha: string; // AAAA-MM-DD
}

export interface Lugar {
  direccion: string;
  numeroCasa?: string | null;
  departamentoCodigo: number;
  departamentoDesc: string;
  ciudadCodigo: number;
  ciudadDesc: string;
  telefono?: string | null;
}

export interface DatosRemision {
  motivo: number; // iMotEmiNR
  motivoOtro?: string | null; // descripción libre cuando el motivo es 99
  responsable: number; // iRespEmiNR
  kmRecorridos: number; // dKmR (obligatorio desde la NT009)
  fechaFuturaFactura?: Date | null; // dFecEm
  cdcAsociado?: string | null; // factura relacionada (opcional)
  traslado: {
    tipoTransporte: 1 | 2; // propio / tercero
    modalidad: 1 | 2 | 3 | 4;
    responsableFlete: number;
    fechaInicio: Date;
    fechaFin: Date;
    salida: Lugar;
    entrega: Lugar;
    vehiculo: { tipo: string; marca: string; tipoIdentificacion: 1 | 2; numero: string };
    transportista: {
      contribuyente: boolean;
      nombre: string;
      ruc?: string | null;
      dv?: number | null;
      tipoDocIdentidad?: number | null;
      numeroDocumento?: string | null;
      domicilioFiscal: string;
      chofer: { documento: string; nombre: string; direccion: string };
    };
  };
}

/** Motivos de emisión de la nota de remisión (iMotEmiNR, E501). */
export const MOTIVOS_NR: Record<number, string> = {
  1: 'Traslado por ventas',
  2: 'Traslado por consignación',
  3: 'Exportación',
  4: 'Traslado por compra',
  5: 'Importación',
  6: 'Traslado por devolución',
  7: 'Traslado entre locales de la empresa',
  8: 'Traslado de bienes por transformación',
  9: 'Traslado de bienes por reparación',
  10: 'Traslado por emisor móvil',
  11: 'Exhibición o demostración',
  12: 'Participación en ferias',
  13: 'Traslado de encomienda',
  14: 'Decomiso',
  99: 'Otro',
};

/** Responsable de la emisión de la nota de remisión (iRespEmiNR, E503). */
export const RESPONSABLES_NR: Record<number, string> = {
  1: 'Emisor de la factura',
  2: 'Poseedor de la factura y bienes',
  3: 'Empresa transportista',
  4: 'Despachante de Aduanas',
  5: 'Agente de transporte o intermediario',
};

export const MODALIDADES_TRANSPORTE: Record<number, string> = { 1: 'Terrestre', 2: 'Fluvial', 3: 'Aéreo', 4: 'Multimodal' };
/** Responsable del costo del flete (iRespFlete, E908). */
export const RESPONSABLES_FLETE: Record<number, string> = {
  1: 'Emisor de la Factura Electrónica',
  2: 'Receptor de la Factura Electrónica',
  3: 'Tercero',
  4: 'Agente intermediario del transporte (cuando intervenga)',
  5: 'Transporte propio',
};

/** Motivos de emisión de la nota de crédito (iMotEmi, Manual Técnico E401). */
export const MOTIVOS_NC: Record<number, string> = {
  1: 'Devolución y Ajuste de precios',
  2: 'Devolución',
  3: 'Descuento',
  4: 'Bonificación',
  5: 'Crédito incobrable',
  6: 'Recupero de costo',
  7: 'Recupero de gasto',
  8: 'Ajuste de precio',
};

type Nodo = Record<string, unknown>;

/** Quita claves undefined/null para que no aparezcan en el XML (el orden se conserva). */
/**
 * Texto apto para SIFEN: los caracteres de control (tabulación, saltos de línea, etc.) pasan a
 * espacio y se quitan los espacios de más. Ej.: "LOVALI JUST G FEM.<TAB>100ML" → "LOVALI JUST G FEM. 100ML".
 */
export function textoSifen(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/ {2,}/g, ' ').trim();
}

function limpio(obj: Nodo): Nodo {
  const out: Nodo = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null || v === '') continue;
    const valor = typeof v === 'string' ? textoSifen(v) : v;
    if (valor === '') continue;
    out[k] = Array.isArray(valor) ? valor.map((x) => (typeof x === 'object' ? limpio(x as Nodo) : typeof x === 'string' ? textoSifen(x) : x)) : typeof valor === 'object' ? limpio(valor as Nodo) : valor;
  }
  return out;
}

function datosReceptor(r: Receptor): Nodo {
  const base: Nodo = {
    iNatRec: r.contribuyente ? 1 : 2,
    iTiOpe: r.tipoOperacion,
    cPaisRec: r.pais ?? 'PRY',
    dDesPaisRe: PAISES[r.pais ?? 'PRY'] ?? r.pais,
  };
  if (r.contribuyente) {
    Object.assign(base, {
      iTiContRec: r.tipoContribuyente ?? 2,
      dRucRec: r.ruc,
      dDVRec: r.dv,
    });
  } else {
    const tipo = r.tipoDocIdentidad ?? 5;
    Object.assign(base, {
      iTipIDRec: tipo,
      dDTipIDRec: TIPOS_DOC_IDENTIDAD[tipo] ?? 'Otro',
      dNumIDRec: tipo === 5 ? '0' : r.numeroDocumento,
    });
  }
  base.dNomRec = r.razonSocial;
  base.dNomFanRec = r.nombreFantasia;
  if (r.direccion) {
    base.dDirRec = r.direccion;
    base.dNumCasRec = r.numeroCasa || '0';
    if (r.departamentoCodigo && r.ciudadCodigo) {
      base.cDepRec = r.departamentoCodigo;
      base.dDesDepRec = r.departamentoDesc;
      if (r.distritoCodigo && r.distritoDesc) {
        base.cDisRec = r.distritoCodigo;
        base.dDesDisRec = r.distritoDesc;
      }
      base.cCiuRec = r.ciudadCodigo;
      base.dDesCiuRec = r.ciudadDesc;
    }
  }
  base.dEmailRec = r.email;
  return base;
}

/** E900: datos del transporte de la nota de remisión. */
function transporte(t: DatosRemision['traslado']): Nodo {
  const lugar = (l: Lugar, sufijo: 'Sal' | 'Ent') => ({
    [`dDirLoc${sufijo}`]: l.direccion,
    [`dNumCas${sufijo}`]: l.numeroCasa || '0',
    [`cDep${sufijo}`]: l.departamentoCodigo,
    [`dDesDep${sufijo}`]: l.departamentoDesc,
    [`cCiu${sufijo}`]: l.ciudadCodigo,
    [`dDesCiu${sufijo}`]: l.ciudadDesc,
    [`dTel${sufijo}`]: l.telefono,
  });
  const tr = t.transportista;
  const v = t.vehiculo;
  return {
    iTipTrans: t.tipoTransporte,
    dDesTipTrans: t.tipoTransporte === 1 ? 'Propio' : 'Tercero',
    iModTrans: t.modalidad,
    dDesModTrans: MODALIDADES_TRANSPORTE[t.modalidad],
    iRespFlete: t.responsableFlete,
    dIniTras: fechaSifen(t.fechaInicio),
    dFinTras: fechaSifen(t.fechaFin),
    gCamSal: lugar(t.salida, 'Sal'),
    gCamEnt: lugar(t.entrega, 'Ent'),
    gVehTras: {
      dTiVehTras: v.tipo,
      dMarVeh: v.marca,
      dTipIdenVeh: v.tipoIdentificacion,
      dNroIDVeh: v.tipoIdentificacion === 1 ? v.numero : undefined,
      dNroMatVeh: v.tipoIdentificacion === 2 ? v.numero : undefined,
    },
    gCamTrans: {
      iNatTrans: tr.contribuyente ? 1 : 2,
      dNomTrans: tr.nombre,
      dRucTrans: tr.contribuyente ? tr.ruc : undefined,
      dDVTrans: tr.contribuyente ? tr.dv : undefined,
      iTipIDTrans: tr.contribuyente ? undefined : tr.tipoDocIdentidad ?? 1,
      dDTipIDTrans: tr.contribuyente ? undefined : TIPOS_DOC_IDENTIDAD[tr.tipoDocIdentidad ?? 1],
      dNumIDTrans: tr.contribuyente ? undefined : tr.numeroDocumento,
      dNumIDChof: tr.chofer.documento,
      dNomChof: tr.chofer.nombre,
      dDomFisc: tr.domicilioFiscal,
      dDirChof: tr.chofer.direccion,
    },
  };
}

/** Construye el XML rDE (sin firma) de una Factura, Nota de Crédito o Nota de Remisión Electrónica. */
export function construirXmlFactura(d: DatosFactura): string {
  const { calculo: c, emisor: e } = d;
  const tipoDE = d.tipoDocumento ?? 1;
  const esNC = tipoDE === 5;
  const esNR = tipoDE === 7;
  if (esNC && !d.notaCredito) throw new Error('Nota de crédito sin documento asociado');
  if (esNR && !d.remision) throw new Error('Nota de remisión sin datos del traslado');
  const t = c.totales;
  const dec = c.decimales;
  const m = (n: number) => num(n, dec);

  const pago: PagoContado = d.pago ?? { tipo: 1 };
  if ((pago.tipo === 3 || pago.tipo === 4) && !pago.tarjeta) throw new Error('Pago con tarjeta sin datos de la tarjeta');
  if (pago.tipo === 2 && !pago.cheque) throw new Error('Pago con cheque sin número ni banco');
  const tipoImpuesto = e.tipoImpuesto ?? 1;
  if (!TIPOS_IMPUESTO[tipoImpuesto]) throw new Error(`Tipo de impuesto ${tipoImpuesto} no soportado`);

  const condicion: Nodo =
    d.condicion === 1
      ? {
          iCondOpe: 1,
          dDCondOpe: CONDICION_OPERACION[1],
          gPaConEIni: {
            iTiPago: pago.tipo,
            dDesTiPag: TIPOS_PAGO[pago.tipo],
            dMonTiPag: m(t.totalGeneral),
            cMoneTiPag: c.moneda,
            dDMoneTiPag: MONEDAS[c.moneda],
            dTiCamTiPag: c.moneda !== 'PYG' ? d.tipoCambio : undefined,
            // E620: tarjeta de crédito o débito
            gPagTarCD: (pago.tipo === 3 || pago.tipo === 4) ? {
              iDenTarj: pago.tarjeta!.denominacion,
              dDesDenTarj: pago.tarjeta!.denominacion === 99 ? (pago.tarjeta!.descripcion || 'Otra') : DENOMINACIONES_TARJETA[pago.tarjeta!.denominacion],
              iForProPa: pago.tarjeta!.forma,
              dCodAuOpe: pago.tarjeta!.autorizacion,
            } : undefined,
            // E630: cheque
            gPagCheq: pago.tipo === 2 ? { dNumCheq: pago.cheque!.numero, dBcoEmi: pago.cheque!.banco } : undefined,
          },
        }
      : {
          iCondOpe: 2,
          dDCondOpe: CONDICION_OPERACION[2],
          gPagCred: { iCondCred: 1, dDCondCred: 'Plazo', dPlazoCre: d.plazoCredito || '30 días' },
        };

  const items = c.items.map((it) => ({
    dCodInt: it.codigo,
    dDesProSer: it.descripcion,
    cUniMed: it.unidadMedida,
    dDesUniMed: UNIDADES_MEDIDA[it.unidadMedida] ?? 'UNI',
    dCantProSer: num(it.cantidad, 4),
    dInfItem: it.codigoBarras || undefined, // información del ítem: aquí va el código de barras
    // E721 / E730: la nota de remisión no lleva valores ni IVA por ítem
    ...(esNR ? {} : {
    gValorItem: {
      dPUniProSer: num(it.precioUnitario, 8),
      dTotBruOpeItem: m(it.totalBruto),
      gValorRestaItem: {
        dDescItem: num(it.descuentoUnitario, 8),
        dPorcDesIt: it.descuentoUnitario > 0 ? num(it.porcentajeDescuento, 8) : undefined,
        dDescGloItem: '0',
        dAntPreUniIt: '0',
        dAntGloPreUniIt: '0',
        dTotOpeItem: m(it.totalOperacion),
      },
    },
    gCamIVA: {
      iAfecIVA: it.afectacionIva,
      dDesAfecIVA: AFECTACION_IVA[it.afectacionIva],
      dPropIVA: it.proporcionIva,
      dTasaIVA: it.tasaIva,
      dBasGravIVA: num(it.baseGravada, 8),
      dLiqIVAItem: num(it.liquidacionIva, 8),
      dBasExe: num(it.baseExenta, 8),
    },
    }),
  }));

  const de: Nodo = {
    '@Id': d.cdc,
    dDVId: d.cdc.slice(-1),
    dFecFirma: fechaHoraSifen(d.fechaFirma),
    dSisFact: 1,
    gOpeDE: {
      iTipEmi: 1,
      dDesTipEmi: 'Normal',
      dCodSeg: d.codigoSeguridad,
      dInfoEmi: d.infoAdicional,
    },
    gTimb: {
      iTiDE: tipoDE,
      dDesTiDE: TIPOS_DOCUMENTO[tipoDE],
      dNumTim: d.timbrado.numero,
      dEst: d.timbrado.establecimiento,
      dPunExp: d.timbrado.puntoExpedicion,
      dNumDoc: String(d.numero).padStart(7, '0'),
      dFeIniT: fechaSifen(d.timbrado.fechaInicio),
    },
    gDatGralOpe: {
      dFeEmiDE: fechaHoraSifen(d.fechaEmision),
      // D010: la nota de remisión no lleva datos de la operación comercial
      gOpeCom: esNR ? undefined : {
        // D011: el tipo de transacción solo va en factura y autofactura
        iTipTra: esNC ? undefined : d.tipoTransaccion,
        dDesTipTra: esNC ? undefined : TIPOS_TRANSACCION[d.tipoTransaccion],
        iTImp: tipoImpuesto,
        dDesTImp: TIPOS_IMPUESTO[tipoImpuesto],
        cMoneOpe: c.moneda,
        dDesMoneOpe: MONEDAS[c.moneda],
        dCondTiCam: c.moneda !== 'PYG' ? 1 : undefined,
        dTiCam: c.moneda !== 'PYG' ? d.tipoCambio : undefined,
      },
      gEmis: {
        dRucEm: e.ruc,
        dDVEmi: e.dv,
        iTipCont: e.tipoContribuyente,
        cTipReg: e.tipoRegimen,
        dNomEmi: e.razonSocial,
        dNomFanEmi: e.nombreFantasia,
        dDirEmi: e.direccion,
        dNumCas: e.numeroCasa,
        cDepEmi: e.departamentoCodigo,
        dDesDepEmi: e.departamentoDesc,
        cCiuEmi: e.ciudadCodigo,
        dDesCiuEmi: e.ciudadDesc,
        dTelEmi: e.telefono,
        dEmailE: e.email,
        // Solo la actividad principal (las demás quedan registradas en la configuración de la empresa)
        gActEco: { cActEco: e.actividadCodigo, dDesActEco: e.actividadDesc },
      },
      gDatRec: datosReceptor(d.receptor),
    },
    gDtipDE: esNR
      ? {
          // E500: nota de remisión + E900: datos del transporte
          gCamNRE: {
            iMotEmiNR: d.remision!.motivo,
            dDesMotEmiNR: d.remision!.motivo === 99 ? d.remision!.motivoOtro : MOTIVOS_NR[d.remision!.motivo],
            iRespEmiNR: d.remision!.responsable,
            dDesRespEmiNR: RESPONSABLES_NR[d.remision!.responsable],
            dKmR: d.remision!.kmRecorridos,
            dFecEm: d.remision!.fechaFuturaFactura ? fechaSifen(d.remision!.fechaFuturaFactura) : undefined,
          },
          gCamItem: items,
          gTransp: transporte(d.remision!.traslado),
        }
      : esNC
      ? {
          // E400: nota de crédito (sin condición de operación)
          gCamNCDE: { iMotEmi: d.notaCredito!.motivo, dDesMotEmi: MOTIVOS_NC[d.notaCredito!.motivo] },
          gCamItem: items,
        }
      : {
          gCamFE: { iIndPres: 1, dDesIndPres: 'Operación presencial' },
          gCamCond: condicion,
          gCamItem: items,
        },
    // F001: la nota de remisión no lleva totales
    gTotSub: esNR ? undefined : {
      dSubExe: m(t.subExento),
      dSubExo: m(t.subExonerado),
      dSub5: m(t.sub5),
      dSub10: m(t.sub10),
      dTotOpe: m(t.totalOperacion),
      dTotDesc: m(t.totalDescuento),
      dTotDescGlotem: '0',
      dTotAntItem: '0',
      dTotAnt: '0',
      dPorcDescTotal: '0',
      dDescTotal: m(t.totalDescuento),
      dAnticipo: '0',
      dRedon: '0',
      dTotGralOpe: m(t.totalGeneral),
      dIVA5: m(t.iva5),
      dIVA10: m(t.iva10),
      dLiqTotIVA5: '0',
      dLiqTotIVA10: '0',
      dTotIVA: m(t.totalIva),
      dBaseGrav5: m(t.baseGravada5),
      dBaseGrav10: m(t.baseGravada10),
      dTBasGraIVA: m(t.totalBaseGravada),
      // F023: obligatorio con moneda extranjera (total general convertido a guaraníes)
      dTotalGs: c.moneda !== 'PYG' ? String(Math.round(t.totalGeneral * Number(d.tipoCambio))) : undefined,
    },
    // H001: documento asociado (obligatorio en nota de crédito; opcional en remisión)
    gCamDEAsoc: esNC
      ? docAsociadoNC(d.notaCredito!)
      : esNR && d.remision!.cdcAsociado
      ? { iTipDocAso: 1, dDesTipDocAso: 'Electrónico', dCdCDERef: d.remision!.cdcAsociado }
      : undefined,
  };

  const doc = create({ version: '1.0', encoding: 'UTF-8' }, {
    rDE: {
      '@xmlns': SIFEN_NS,
      '@xmlns:xsi': 'http://www.w3.org/2001/XMLSchema-instance',
      '@xsi:schemaLocation': SIFEN_SCHEMA_LOCATION,
      dVerFor: SIFEN_VERSION,
      DE: limpio(de),
    },
  });
  return doc.end({ prettyPrint: false });
}

/** H001: documento asociado a la nota de crédito, electrónico (por CDC) o impreso (timbrado y número). */
function docAsociadoNC(nc: NonNullable<DatosFactura['notaCredito']>): Nodo {
  if (nc.cdcAsociado) return { iTipDocAso: 1, dDesTipDocAso: 'Electrónico', dCdCDERef: nc.cdcAsociado };
  const di = nc.impreso;
  if (!di) throw new Error('Nota de crédito sin documento asociado');
  return {
    iTipDocAso: 2,
    dDesTipDocAso: 'Impreso',
    dNTimDI: di.timbrado,
    dEstDocAso: di.establecimiento,
    dPExpDocAso: di.puntoExpedicion,
    dNumDocAso: String(di.numero).padStart(7, '0'),
    iTipoDocAso: 1,
    dDTipoDocAso: 'Factura',
    dFecEmiDI: di.fecha,
  };
}

/** Agrega gCamFuFD con el QR después de la firma (debe ir al final de rDE). */
export function agregarQR(xmlFirmado: string, urlQR: string): string {
  const escapado = urlQR.replace(/&/g, '&amp;');
  return xmlFirmado.replace('</rDE>', `<gCamFuFD><dCarQR>${escapado}</dCarQR></gCamFuFD></rDE>`);
}

/** Quita la declaración <?xml ...?> para incrustar el XML dentro de un sobre SOAP. */
export function sinDeclaracion(xml: string): string {
  return xml.replace(/^<\?xml[^>]*\?>\s*/, '');
}
