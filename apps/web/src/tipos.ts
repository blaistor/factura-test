export type RolUsuario = 'superadmin' | 'admin' | 'usuario';

export const NOMBRE_ROL: Record<RolUsuario, string> = {
  superadmin: 'Superusuario',
  admin: 'Administrador de empresas',
  usuario: 'Usuario de empresa',
};

export interface EmpresaRef {
  id: string;
  razonSocial: string;
  ruc: string;
  dv: number;
}

/** Usuario con sesión iniciada */
export interface Usuario {
  id: string;
  nombre: string;
  email: string;
  rol: RolUsuario;
  empresas: EmpresaRef[];
}

/** Usuario en la pantalla de gestión */
export interface UsuarioGestion extends Usuario {
  activo: boolean;
  createdAt: string;
}

export interface Empresa {
  id: string;
  ruc: string;
  dv: number;
  razonSocial: string;
  nombreFantasia?: string | null;
  tipoContribuyente: number;
  tipoImpuesto?: number;
  tipoRegimen?: number | null;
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
  /** Todas las actividades económicas; la primera es la principal */
  actividades: ActividadEconomica[];
  ambiente: 'test' | 'prod';
  soloPruebas: boolean;
  idCsc: string;
  tieneCsc: boolean;
  tieneCertificado: boolean;
  tieneApiKey: boolean;
  apiKeyPrefijo?: string | null;
  certificadoTitular?: string | null;
  certificadoVence?: string | null;
  activa: boolean;
  _count?: { documentos: number; usuarios: number };
}

export interface Cliente {
  id: string;
  contribuyente: boolean;
  tipoContribuyente?: number | null;
  ruc?: string | null;
  dv?: number | null;
  tipoDocIdentidad?: number | null;
  numeroDocumento?: string | null;
  razonSocial: string;
  tipoOperacion: number;
  email?: string | null;
  telefono?: string | null;
  direccion?: string | null;
}

export interface Producto {
  id: string;
  codigo: string;
  descripcion: string;
  unidadMedida: number;
  precio: number;
  tasaIva: 0 | 5 | 10;
  activo: boolean;
}

export interface Timbrado {
  id: string;
  numero: string;
  fechaInicio: string;
  tipoDocumento: number;
  establecimiento: string;
  puntoExpedicion: string;
  rangoDesde: number;
  rangoHasta: number;
  ultimoNumero: number;
  activo: boolean;
}

export type EstadoDoc = 'generado' | 'enviado' | 'en_lote' | 'aprobado' | 'aprobado_obs' | 'rechazado' | 'cancelado' | 'error_envio';

export interface Documento {
  id: string;
  tipoDocumento: number;
  documentoOrigenId?: string | null;
  origenNumero?: string | null;
  numeroCompleto: string;
  cdc: string;
  fechaEmision: string;
  receptorNombre: string;
  receptorDoc: string;
  moneda: string;
  totalGeneral: number;
  totalIva: number;
  estado: EstadoDoc;
  codigoRespuesta?: string | null;
  mensajeRespuesta?: string | null;
  qrUrl: string;
  correoEstado?: 'enviado' | 'error' | 'sin_correo' | null;
  correoPara?: string | null;
  correoMensaje?: string | null;
  correoEnviadoAt?: string | null;
}

export interface ActividadEconomica {
  codigo: string;
  descripcion: string;
}
