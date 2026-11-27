import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { api, sesionStore } from './api';
import type { EstadoDoc } from './tipos';

const ESTADOS: Record<EstadoDoc, [string, string]> = {
  generado: ['Generado', 'b-info'],
  enviado: ['Enviado', 'b-info'],
  en_lote: ['En proceso (lote)', 'b-info'],
  aprobado: ['Aprobado', 'b-ok'],
  aprobado_obs: ['Aprobado c/ obs.', 'b-warn'],
  rechazado: ['Rechazado', 'b-err'],
  cancelado: ['Cancelado', 'b-mute'],
  error_envio: ['Error de envío', 'b-err'],
};
export const NOMBRES_ESTADO = ESTADOS;

export function EstadoBadge({ estado }: { estado: EstadoDoc }) {
  const [txt, cls] = ESTADOS[estado] ?? [estado, 'b-mute'];
  return <span className={`badge ${cls}`}>{txt}</span>;
}

/** Logo de B-Factura: documento con tilde sobre cuadrado azul redondeado. */
export function Logo({ tam = 30 }: { tam?: number }) {
  return (
    <svg className="logo-marca" width={tam} height={tam} viewBox="0 0 64 64" role="img" aria-label="B-Factura">
      <rect width="64" height="64" rx="15" fill="#2563eb" />
      <path d="M21 13h15l9 9v27a3 3 0 0 1-3 3H21a3 3 0 0 1-3-3V16a3 3 0 0 1 3-3z" fill="none" stroke="#fff" strokeWidth="4" strokeLinejoin="round" />
      <path d="M35 13v10h10" fill="none" stroke="#fff" strokeWidth="4" strokeLinejoin="round" />
      <path d="M24.5 37.5l5 5 10-10" fill="none" stroke="#fff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Alerta({ tipo = 'err', children }: { tipo?: 'err' | 'ok' | 'info'; children: ReactNode }) {
  if (!children) return null;
  return <div className={`alerta ${tipo}`}>{children}</div>;
}

export function Modal({ titulo, children, onCerrar }: { titulo: string; children: ReactNode; onCerrar: () => void }) {
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === 'Escape' && onCerrar();
    window.addEventListener('keydown', f);
    return () => window.removeEventListener('keydown', f);
  }, [onCerrar]);
  return (
    <div className="modal-fondo" onMouseDown={(e) => e.target === e.currentTarget && onCerrar()}>
      <div className="modal" role="dialog" aria-label={titulo}>
        <h2>{titulo}</h2>
        {children}
      </div>
    </div>
  );
}

/**
 * Memoria de lo último cargado por usuario + empresa + ruta: al volver a una pantalla
 * se muestra al instante y se actualiza por detrás (sin pantallas vacías ni parpadeos).
 */
const cache = new Map<string, unknown>();
const claveCache = (path: string) => `${(sesionStore.token() ?? '').slice(-16)}|${sesionStore.empresa() ?? ''}|${path}`;

/** Carga datos de la API y expone recargar(). */
export function useDatos<T>(path: string | null) {
  const [datos, setDatos] = useState<T | null>(() => (path ? ((cache.get(claveCache(path)) as T) ?? null) : null));
  const [error, setError] = useState('');
  // Empieza "cargando" si todavía no hay nada que mostrar (evita el "no hay datos" momentáneo)
  const [cargando, setCargando] = useState(() => !!path && !cache.has(claveCache(path)));
  const recargar = useCallback(async () => {
    if (!path) return;
    const clave = claveCache(path);
    if (cache.has(clave)) setDatos(cache.get(clave) as T);
    setCargando(true);
    setError('');
    try {
      const d = await api<T>(path);
      cache.set(clave, d);
      setDatos(d);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setCargando(false);
    }
  }, [path]);
  useEffect(() => {
    recargar();
  }, [recargar]);
  return { datos, error, cargando, recargar };
}

/** Devuelve el valor después de `ms` sin cambios (para no consultar en cada tecla). */
export function useDemorado<T>(valor: T, ms = 300): T {
  const [v, setV] = useState(valor);
  useEffect(() => {
    const t = setTimeout(() => setV(valor), ms);
    return () => clearTimeout(t);
  }, [valor, ms]);
  return v;
}

/** Indicador discreto mientras se carga una pantalla por primera vez. */
export function Cargando() {
  return <div className="vacio">Cargando…</div>;
}

export function SinEmpresa() {
  return (
    <div className="card vacio">
      Seleccione una empresa en el menú superior para trabajar con sus documentos.
    </div>
  );
}
