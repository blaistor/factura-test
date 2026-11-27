// Constantes del Manual Técnico SIFEN v150.
// Verificar siempre contra la última versión publicada por la DNIT (ekuatia.set.gov.py).

export const SIFEN_VERSION = '150';
export const SIFEN_NS = 'http://ekuatia.set.gov.py/sifen/xsd';
export const SIFEN_SCHEMA_LOCATION = 'http://ekuatia.set.gov.py/sifen/xsd siRecepDE_v150.xsd';

export type Ambiente = 'test' | 'prod';

export const SIFEN_URLS: Record<Ambiente, { base: string; qr: string }> = {
  test: {
    base: 'https://sifen-test.set.gov.py',
    qr: 'https://ekuatia.set.gov.py/consultas-test/qr?',
  },
  prod: {
    base: 'https://sifen.set.gov.py',
    qr: 'https://ekuatia.set.gov.py/consultas/qr?',
  },
};

export const SIFEN_PATHS = {
  recibe: '/de/ws/sync/recibe.wsdl',
  evento: '/de/ws/eventos/evento.wsdl',
  consulta: '/de/ws/consultas/consulta.wsdl',
  consultaRuc: '/de/ws/consultas/consulta-ruc.wsdl',
  recibeLote: '/de/ws/async/recibe-lote.wsdl',
  consultaLote: '/de/ws/consultas/consulta-lote.wsdl',
};

export const TIPOS_DOCUMENTO: Record<number, string> = {
  1: 'Factura electrónica',
  4: 'Autofactura electrónica',
  5: 'Nota de crédito electrónica',
  6: 'Nota de débito electrónica',
  7: 'Nota de remisión electrónica',
};

export const TIPOS_TRANSACCION: Record<number, string> = {
  1: 'Venta de mercadería',
  2: 'Prestación de servicios',
  3: 'Mixto (Venta de mercadería y servicios)',
};

/** Países más usados (código ISO 3166 alfa-3 según la tabla de SIFEN). */
export const PAISES: Record<string, string> = {
  PRY: 'Paraguay', ARG: 'Argentina', BRA: 'Brasil', BOL: 'Bolivia', URY: 'Uruguay', CHL: 'Chile',
  PER: 'Perú', USA: 'Estados Unidos', ESP: 'España', CHN: 'China', DEU: 'Alemania', ITA: 'Italia', JPN: 'Japón', KOR: 'Corea del Sur',
};

export const TIPOS_DOC_IDENTIDAD: Record<number, string> = {
  1: 'Cédula paraguaya',
  2: 'Pasaporte',
  3: 'Cédula extranjera',
  4: 'Carnet de residencia',
  5: 'Innominado',
  6: 'Tarjeta Diplomática de exoneración fiscal',
  9: 'Otro',
};

// Tabla de unidades de medida: completar desde el Manual Técnico según lo que venda cada empresa.
export const UNIDADES_MEDIDA: Record<number, string> = {
  77: 'UNI',
};

export const MONEDAS: Record<string, string> = {
  PYG: 'Guarani',
  USD: 'US Dollar',
};

export const AFECTACION_IVA: Record<number, string> = {
  1: 'Gravado IVA',
  2: 'Exonerado (Art. 83- Ley 125/91)',
  3: 'Exento',
  4: 'Gravado parcial (Grav- Exento)',
};

export const CONDICION_OPERACION: Record<number, string> = {
  1: 'Contado',
  2: 'Crédito',
};

export const TIPOS_OPERACION: Record<number, string> = {
  1: 'B2B',
  2: 'B2C',
  3: 'B2G',
  4: 'B2F',
};

/**
 * Tipo de impuesto afectado (iTImp, D013). Se admiten los que solo usan gCamIVA:
 * 1 IVA y 5 IVA - Renta. ISC (2), Renta (3) y Ninguno (4) requieren grupos que el generador no arma.
 */
export const TIPOS_IMPUESTO: Record<number, string> = { 1: 'IVA', 5: 'IVA - Renta' };

/** Tipo de pago al contado (iTiPago, E606). */
export const TIPOS_PAGO: Record<number, string> = {
  1: 'Efectivo',
  2: 'Cheque',
  3: 'Tarjeta de crédito',
  4: 'Tarjeta de débito',
  5: 'Transferencia',
};

/** Denominación de la tarjeta (iDenTarj, E621). */
export const DENOMINACIONES_TARJETA: Record<number, string> = {
  1: 'Visa',
  2: 'Mastercard',
  3: 'American Express',
  4: 'Maestro',
  5: 'Panal',
  6: 'Cabal',
  99: 'Otro',
};
