import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { api, onSesionExpirada, sesionStore } from './api';
import type { Usuario } from './tipos';

interface Sesion {
  usuario: Usuario | null;
  cargando: boolean;
  empresaSeleccionada: string | null;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  seleccionarEmpresa: (id: string | null) => void;
}

const Ctx = createContext<Sesion | null>(null);

/** Empresa válida para el usuario: la guardada si tiene acceso, si no la primera asignada. */
function empresaInicial(u: Usuario, guardada: string | null): string | null {
  if (u.rol === 'superadmin') return guardada;
  return u.empresas.some((e) => e.id === guardada) ? guardada : (u.empresas[0]?.id ?? null);
}

export function ProveedorSesion({ children }: { children: ReactNode }) {
  const [usuario, setUsuario] = useState<Usuario | null>(null);
  const [cargando, setCargando] = useState(true);
  const [empresaSeleccionada, setEmpresa] = useState<string | null>(sesionStore.empresa());

  const seleccionarEmpresa = useCallback((id: string | null) => {
    sesionStore.setEmpresa(id);
    setEmpresa(id);
  }, []);

  const logout = useCallback(() => {
    sesionStore.setToken(null);
    sesionStore.setEmpresa(null);
    setEmpresa(null);
    setUsuario(null);
  }, []);

  const iniciar = useCallback(
    (u: Usuario) => {
      seleccionarEmpresa(empresaInicial(u, sesionStore.empresa()));
      setUsuario(u);
    },
    [seleccionarEmpresa],
  );

  useEffect(() => {
    onSesionExpirada(logout);
    if (!sesionStore.token()) {
      setCargando(false);
      return;
    }
    // Sin X-Empresa-Id para que /me no falle si la empresa guardada ya no está asignada
    const guardada = sesionStore.empresa();
    sesionStore.setEmpresa(null);
    api<Usuario>('/auth/me')
      .then((u) => {
        sesionStore.setEmpresa(guardada);
        iniciar(u);
      })
      .catch(logout)
      .finally(() => setCargando(false));
  }, [logout, iniciar]);

  const login = async (email: string, password: string) => {
    sesionStore.setEmpresa(null);
    const r = await api<{ token: string; usuario: Usuario }>('/auth/login', { body: { email, password } });
    sesionStore.setToken(r.token);
    iniciar(r.usuario);
  };

  return (
    <Ctx.Provider value={{ usuario, cargando, empresaSeleccionada, login, logout, seleccionarEmpresa }}>
      {children}
    </Ctx.Provider>
  );
}

export function useSesion() {
  const s = useContext(Ctx);
  if (!s) throw new Error('useSesion fuera de ProveedorSesion');
  return s;
}

/** Empresa con la que se está trabajando. */
export function useEmpresaActiva(): string | null {
  return useSesion().empresaSeleccionada;
}
