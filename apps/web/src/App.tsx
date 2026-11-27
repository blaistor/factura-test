import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { ProveedorSesion, useEmpresaActiva, useSesion } from './sesion';
import { Alerta, Logo, Modal, SinEmpresa, useDatos } from './componentes';
import { api } from './api';
import { NOMBRE_ROL, type Empresa, type EmpresaRef } from './tipos';
import { Login } from './paginas/Login';
import { Inicio } from './paginas/Inicio';
import { Documentos } from './paginas/Documentos';
import { NuevaFactura } from './paginas/NuevaFactura';
import { NuevaRemision } from './paginas/NuevaRemision';
import { NuevaNotaCredito } from './paginas/NuevaNotaCredito';
import { Clientes, Productos } from './paginas/Catalogos';
import { Configuracion } from './paginas/Configuracion';
import { Empresas } from './paginas/Empresas';
import { Usuarios } from './paginas/Usuarios';
import { Plantillas } from './paginas/Plantillas';
import { TimbradosHabilitados } from './paginas/TimbradosHabilitados';
import { Inutilizaciones } from './paginas/Inutilizaciones';

export function App() {
  return (
    <ProveedorSesion>
      <Raiz />
    </ProveedorSesion>
  );
}

function Raiz() {
  const { usuario, cargando } = useSesion();
  if (cargando) return <div className="vacio">Cargando…</div>;
  if (!usuario) return <Login />;
  return <Panel />;
}

/** Selector de empresa: el superusuario ve todas; el administrador, sus asignadas. */
function SelectorEmpresa({ opciones }: { opciones: EmpresaRef[] }) {
  const { empresaSeleccionada, seleccionarEmpresa, usuario } = useSesion();
  return (
    <select
      value={empresaSeleccionada ?? ''}
      onChange={(e) => seleccionarEmpresa(e.target.value || null)}
      style={{ maxWidth: 340 }}
      aria-label="Empresa"
    >
      {usuario!.rol === 'superadmin' && <option value="">— Seleccione empresa —</option>}
      {opciones.map((e) => (
        <option key={e.id} value={e.id}>
          {e.razonSocial} ({e.ruc}-{e.dv})
        </option>
      ))}
    </select>
  );
}

function SelectorSuper() {
  const { datos } = useDatos<Empresa[]>('/empresas');
  return <SelectorEmpresa opciones={datos ?? []} />;
}

function CambiarPassword({ onCerrar }: { onCerrar: () => void }) {
  const [f, setF] = useState({ actual: '', nueva: '', repetir: '' });
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'err'; txt: string } | null>(null);
  const guardar = async () => {
    if (f.nueva !== f.repetir) return setMsg({ tipo: 'err', txt: 'Las contraseñas nuevas no coinciden' });
    try {
      await api('/auth/password', { body: { actual: f.actual, nueva: f.nueva } });
      setMsg({ tipo: 'ok', txt: 'Contraseña actualizada' });
      setF({ actual: '', nueva: '', repetir: '' });
    } catch (e) {
      setMsg({ tipo: 'err', txt: (e as Error).message });
    }
  };
  return (
    <Modal titulo="Cambiar mi contraseña" onCerrar={onCerrar}>
      {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}
      <div className="stack" style={{ gap: 12 }}>
        <label className="f">Contraseña actual<input type="password" autoComplete="current-password" value={f.actual} onChange={(e) => setF({ ...f, actual: e.target.value })} /></label>
        <label className="f">Nueva contraseña <span className="h">recomendado 8 o más caracteres</span><input type="password" autoComplete="new-password" value={f.nueva} onChange={(e) => setF({ ...f, nueva: e.target.value })} /></label>
        <label className="f">Repetir nueva contraseña<input type="password" autoComplete="new-password" value={f.repetir} onChange={(e) => setF({ ...f, repetir: e.target.value })} /></label>
      </div>
      <div className="modal-pie">
        <button className="btn" onClick={onCerrar}>Cerrar</button>
        <button className="btn btn-primary" disabled={!f.actual || !f.nueva} onClick={guardar}>Guardar</button>
      </div>
    </Modal>
  );
}

/** Etiqueta de la instalación: a qué SIFEN puede conectarse este servidor (SIFEN_AMBIENTES). */
function Instancia() {
  const [amb, setAmb] = useState<string[] | null>(null);
  useEffect(() => {
    fetch('/api/salud')
      .then((r) => r.json())
      .then((d) => setAmb(Array.isArray(d.ambientes) ? d.ambientes : null))
      .catch(() => setAmb(null));
  }, []);
  if (!amb) return null;
  if (amb.includes('prod') && !amb.includes('test'))
    return <span className="instancia prod" title="Los documentos se envían a SIFEN real y tienen validez fiscal">PRODUCCIÓN</span>;
  if (!amb.includes('prod'))
    return <span className="instancia test" title="Esta instalación solo se conecta a sifen-test">INSTALACIÓN DE PRUEBAS</span>;
  return <span className="instancia test">PRUEBAS + PRODUCCIÓN</span>;
}

function Panel() {
  const { usuario, logout } = useSesion();
  const empresaId = useEmpresaActiva();
  const [menu, setMenu] = useState(false);
  const [pass, setPass] = useState(false);
  const loc = useLocation();
  // Cada pantalla empieza arriba (si no, conserva el scroll de la anterior)
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [loc.pathname]);
  const u = usuario!;
  const esSuper = u.rol === 'superadmin';
  const gestiona = esSuper || u.rol === 'admin';
  const conEmpresa = (el: JSX.Element) => (empresaId ? el : <SinEmpresa />);

  return (
    <div className="app">
      <aside className={`side ${menu ? 'abierto' : ''}`} onClick={() => setMenu(false)}>
        <div className="brand">
          <Logo />
          <div>
            B-Factura
            <small>by B-System</small>
          </div>
        </div>
        <nav className="nav">
          <NavLink to="/" end>Inicio</NavLink>
          <NavLink to="/nueva">Nueva factura</NavLink>
          <NavLink to="/nota-credito">Nota de crédito</NavLink>
          <NavLink to="/remision">Nota de remisión</NavLink>
          <NavLink to="/documentos">Documentos</NavLink>
          <NavLink to="/inutilizados">Rangos inutilizados</NavLink>
          <div className="sep">Catálogos</div>
          <NavLink to="/clientes">Clientes</NavLink>
          <NavLink to="/productos">Productos</NavLink>
          {gestiona && (
            <>
              <div className="sep">Administración</div>
              <NavLink to="/configuracion">Configuración</NavLink>
              <NavLink to="/timbrados">Timbrados</NavLink>
              <NavLink to="/plantillas">Plantillas</NavLink>
              <NavLink to="/empresas">Empresas</NavLink>
              <NavLink to="/usuarios">Usuarios</NavLink>
            </>
          )}
        </nav>
        <div className="side-foot">
          <div style={{ color: '#fff' }}>{u.nombre}</div>
          <div>{u.email}</div>
          <div style={{ marginTop: 4 }}>{NOMBRE_ROL[u.rol]}</div>
          <button className="btn btn-sm" onClick={() => setPass(true)}>Cambiar contraseña</button>
          <button className="btn btn-sm" onClick={logout}>Cerrar sesión</button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="btn btn-sm menu-btn" onClick={() => setMenu(true)} aria-label="Abrir menú">☰</button>
          {esSuper ? (
            <SelectorSuper />
          ) : u.empresas.length > 1 ? (
            <SelectorEmpresa opciones={u.empresas} />
          ) : (
            <strong>{u.empresas[0]?.razonSocial}</strong>
          )}
          <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Instancia />
            <span className="muted" style={{ fontSize: 12 }}>{NOMBRE_ROL[u.rol]}</span>
          </span>
        </header>
        <main className="page" key={`${empresaId}-${loc.pathname}`}>
          <Routes>
            <Route path="/" element={conEmpresa(<Inicio />)} />
            <Route path="/nueva" element={conEmpresa(<NuevaFactura />)} />
            <Route path="/nota-credito" element={conEmpresa(<NuevaNotaCredito />)} />
            <Route path="/remision" element={conEmpresa(<NuevaRemision />)} />
            <Route path="/documentos" element={conEmpresa(<Documentos />)} />
            <Route path="/inutilizados" element={conEmpresa(<Inutilizaciones />)} />
            <Route path="/clientes" element={conEmpresa(<Clientes />)} />
            <Route path="/productos" element={conEmpresa(<Productos />)} />
            {gestiona && <Route path="/configuracion" element={conEmpresa(<Configuracion />)} />}
            {gestiona && <Route path="/timbrados" element={conEmpresa(<TimbradosHabilitados />)} />}
            {gestiona && <Route path="/plantillas" element={conEmpresa(<Plantillas />)} />}
            {gestiona && <Route path="/empresas" element={<Empresas />} />}
            {gestiona && <Route path="/usuarios" element={<Usuarios />} />}
            <Route path="*" element={<Navigate to="/" />} />
          </Routes>
        </main>
      </div>
      {pass && <CambiarPassword onCerrar={() => setPass(false)} />}
    </div>
  );
}
