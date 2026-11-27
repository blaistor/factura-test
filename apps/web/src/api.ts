// Cliente HTTP del panel. Agrega el token y, para superadmin, la empresa seleccionada.

export class ApiError extends Error {
  constructor(public status: number, message: string, public detalle?: unknown) {
    super(message);
  }
}

const KEY_TOKEN = 'kh_token';
const KEY_EMPRESA = 'kh_empresa';

const leer = (k: string) => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const escribir = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* almacenamiento no disponible */
  }
};

export const sesionStore = {
  token: () => leer(KEY_TOKEN),
  setToken: (t: string | null) => escribir(KEY_TOKEN, t),
  empresa: () => leer(KEY_EMPRESA),
  setEmpresa: (id: string | null) => escribir(KEY_EMPRESA, id),
};

let alExpirar: () => void = () => {};
export const onSesionExpirada = (fn: () => void) => (alExpirar = fn);

function headers(extra?: HeadersInit): Headers {
  const h = new Headers(extra);
  const t = sesionStore.token();
  if (t) h.set('Authorization', `Bearer ${t}`);
  const e = sesionStore.empresa();
  if (e) h.set('X-Empresa-Id', e);
  return h;
}

function mensajeDe(body: { error?: string; detalle?: { fieldErrors?: Record<string, string[]> } }) {
  const campos = body.detalle?.fieldErrors;
  if (campos && Object.keys(campos).length) {
    return `${body.error}: ${Object.entries(campos).map(([k, v]) => `${k} (${v.join(', ')})`).join('; ')}`;
  }
  return body.error ?? 'Error inesperado';
}

export async function api<T = unknown>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: headers(opts.body ? { 'Content-Type': 'application/json' } : undefined),
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  if (res.status === 401 && !path.startsWith('/auth/login')) alExpirar();
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, mensajeDe(body), body.detalle);
  return body as T;
}

/** POST que devuelve un archivo (ej: vista previa PDF). */
export async function apiBlob(path: string, body: unknown): Promise<Blob> {
  const res = await fetch(`/api${path}`, {
    method: 'POST',
    headers: headers({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    throw new ApiError(res.status, mensajeDe(b), b.detalle);
  }
  return res.blob();
}

/** Abre un archivo protegido (PDF/XML) en una pestaña nueva o lo descarga. */
export async function abrirArchivo(path: string, nombre?: string) {
  const res = await fetch(`/api${path}`, { headers: headers() });
  if (!res.ok) {
    const detalle = await res.json().then((j: { error?: string }) => j.error).catch(() => undefined);
    throw new ApiError(res.status, detalle ?? 'No se pudo obtener el archivo');
  }
  const url = URL.createObjectURL(await res.blob());
  if (nombre) {
    const a = document.createElement('a');
    a.href = url;
    a.download = nombre;
    a.click();
  } else {
    window.open(url, '_blank');
  }
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
