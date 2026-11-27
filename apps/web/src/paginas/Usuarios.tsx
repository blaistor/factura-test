import { useState } from 'react';
import { api } from '../api';
import { Alerta, Modal, useDatos } from '../componentes';
import { useSesion } from '../sesion';
import { NOMBRE_ROL, type Empresa, type EmpresaRef, type RolUsuario, type UsuarioGestion } from '../tipos';

interface Form {
  id?: string;
  nombre: string;
  email: string;
  rol: RolUsuario;
  empresas: string[];
  activo: boolean;
  password: string;
}

const AYUDA_ROL: Record<RolUsuario, string> = {
  superadmin: 'Ve y administra todas las empresas y usuarios. No se asigna a empresas.',
  admin: 'Administra una o más empresas asignadas: configuración, certificado, catálogos, facturas y sus usuarios.',
  usuario: 'Trabaja dentro de una sola empresa: emite facturas y carga clientes y productos.',
};

export function Usuarios() {
  const { usuario } = useSesion();
  const esSuper = usuario!.rol === 'superadmin';
  const { datos, error, recargar } = useDatos<UsuarioGestion[]>('/usuarios');
  // Empresas que se pueden asignar: todas (superusuario) o las propias (administrador)
  const todas = useDatos<Empresa[]>(esSuper ? '/empresas' : null);
  const empresas: EmpresaRef[] = esSuper ? (todas.datos ?? []) : usuario!.empresas;

  const [form, setForm] = useState<Form | null>(null);
  const [err, setErr] = useState('');
  const [filtro, setFiltro] = useState('');

  const nuevo = () => {
    setErr('');
    setForm({ nombre: '', email: '', rol: 'usuario', empresas: empresas.length === 1 ? [empresas[0].id] : [], activo: true, password: '' });
  };
  const editar = (u: UsuarioGestion) => {
    setErr('');
    setForm({ id: u.id, nombre: u.nombre, email: u.email, rol: u.rol, empresas: u.empresas.map((e) => e.id), activo: u.activo, password: '' });
  };

  const cambiarRol = (rol: RolUsuario) => {
    if (!form) return;
    const empresasRol = rol === 'superadmin' ? [] : rol === 'usuario' ? form.empresas.slice(0, 1) : form.empresas;
    setForm({ ...form, rol, empresas: empresasRol });
  };

  const alternarEmpresa = (id: string) => {
    if (!form) return;
    setForm({ ...form, empresas: form.empresas.includes(id) ? form.empresas.filter((x) => x !== id) : [...form.empresas, id] });
  };

  const guardar = async () => {
    if (!form) return;
    setErr('');
    const body = { nombre: form.nombre, email: form.email, rol: form.rol, empresas: form.empresas, activo: form.activo, password: form.password || undefined };
    try {
      if (form.id) await api(`/usuarios/${form.id}`, { method: 'PUT', body });
      else await api('/usuarios', { body });
      setForm(null);
      recargar();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const eliminar = async (u: UsuarioGestion) => {
    if (!confirm(`¿Eliminar al usuario ${u.nombre} (${u.email})? Esta acción no se puede deshacer.`)) return;
    try {
      await api(`/usuarios/${u.id}`, { method: 'DELETE' });
      recargar();
    } catch (e) {
      alert((e as Error).message);
    }
  };

  const lista = (datos ?? []).filter((u) => {
    const q = filtro.trim().toLowerCase();
    return !q || u.nombre.toLowerCase().includes(q) || u.email.includes(q) || u.empresas.some((e) => e.razonSocial.toLowerCase().includes(q));
  });
  const rolesDisponibles: RolUsuario[] = esSuper ? ['superadmin', 'admin', 'usuario'] : ['usuario'];

  return (
    <div>
      <div className="page-head">
        <h1>Usuarios</h1>
        <button className="btn btn-primary" onClick={nuevo}>+ Nuevo usuario</button>
      </div>
      {!esSuper && <Alerta tipo="info">Como administrador, puede crear y gestionar usuarios de sus empresas asignadas.</Alerta>}
      <div className="filtros"><input placeholder="Buscar nombre, usuario o empresa…" value={filtro} onChange={(e) => setFiltro(e.target.value)} /></div>
      <Alerta>{error}</Alerta>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Nombre</th><th>Usuario</th><th>Rol</th><th>Empresas</th><th>Estado</th><th></th></tr></thead>
          <tbody>
            {lista.map((u) => (
              <tr key={u.id}>
                <td>{u.nombre}{u.id === usuario!.id && <span className="muted"> (yo)</span>}</td>
                <td className="mono">{u.email}</td>
                <td><span className={`badge ${u.rol === 'superadmin' ? 'b-warn' : u.rol === 'admin' ? 'b-info' : 'b-mute'}`}>{NOMBRE_ROL[u.rol]}</span></td>
                <td>
                  {u.rol === 'superadmin' ? <span className="muted">Todas</span> : u.empresas.map((e) => <div key={e.id}>{e.razonSocial}</div>)}
                </td>
                <td><span className={`badge ${u.activo ? 'b-ok' : 'b-mute'}`}>{u.activo ? 'Activo' : 'Inactivo'}</span></td>
                <td>
                  <div className="acciones">
                    <button className="btn btn-sm" onClick={() => editar(u)}>Editar</button>
                    {u.id !== usuario!.id && <button className="btn btn-sm btn-danger" onClick={() => eliminar(u)}>Eliminar</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {datos && !lista.length && <div className="vacio">No hay usuarios.</div>}
      </div>

      {form && (
        <Modal titulo={form.id ? 'Editar usuario' : 'Nuevo usuario'} onCerrar={() => setForm(null)}>
          <Alerta>{err}</Alerta>
          <div className="form-grid">
            <label className="f">Nombre completo<input value={form.nombre} onChange={(e) => setForm({ ...form, nombre: e.target.value })} /></label>
            <label className="f">
              Usuario o correo <span className="h">para iniciar sesión</span>
              <input value={form.email} autoCapitalize="none" onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </label>
            <label className="f">
              {form.id ? 'Nueva contraseña' : 'Contraseña'} <span className="h">{form.id ? 'vacío = no cambiar' : 'mínimo 4, recomendado 8+'}</span>
              <input type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
            </label>
            <label className="f">
              Rol
              <select value={form.rol} disabled={!esSuper} onChange={(e) => cambiarRol(e.target.value as RolUsuario)}>
                {rolesDisponibles.map((r) => <option key={r} value={r}>{NOMBRE_ROL[r]}</option>)}
              </select>
            </label>
          </div>
          <p className="muted" style={{ margin: '10px 0' }}>{AYUDA_ROL[form.rol]}</p>

          {form.rol === 'admin' && (
            <div className="card" style={{ padding: 12 }}>
              <strong>Empresas que administra</strong> <span className="muted">(una o más)</span>
              <div className="stack" style={{ gap: 6, marginTop: 8, maxHeight: 220, overflow: 'auto' }}>
                {empresas.map((e) => (
                  <label key={e.id} className="check">
                    <input type="checkbox" checked={form.empresas.includes(e.id)} onChange={() => alternarEmpresa(e.id)} />
                    {e.razonSocial} <span className="muted mono">{e.ruc}-{e.dv}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          {form.rol === 'usuario' && (
            <label className="f">
              Empresa
              <select value={form.empresas[0] ?? ''} onChange={(e) => setForm({ ...form, empresas: e.target.value ? [e.target.value] : [] })}>
                <option value="">— Seleccione la empresa —</option>
                {empresas.map((e) => <option key={e.id} value={e.id}>{e.razonSocial} ({e.ruc}-{e.dv})</option>)}
              </select>
            </label>
          )}

          <label className="check" style={{ marginTop: 14 }}>
            <input type="checkbox" checked={form.activo} disabled={form.id === usuario!.id} onChange={(e) => setForm({ ...form, activo: e.target.checked })} />
            Usuario activo (puede iniciar sesión)
          </label>

          <div className="modal-pie">
            <button className="btn" onClick={() => setForm(null)}>Cancelar</button>
            <button className="btn btn-primary" disabled={!form.nombre || !form.email || (!form.id && !form.password)} onClick={guardar}>Guardar</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
