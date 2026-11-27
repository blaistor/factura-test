import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { Alerta, Modal, useDatos } from '../componentes';
import { useSesion } from '../sesion';
import type { Empresa } from '../tipos';
import { EMPRESA_NUEVA, FormEmpresa, normalizarEmpresa, type DatosEmpresa } from './FormEmpresa';

/** Superusuario: todas las empresas (crear, activar, bloqueo de pruebas). Administrador: solo sus empresas asignadas. */
export function Empresas() {
  const { usuario, empresaSeleccionada, seleccionarEmpresa } = useSesion();
  const esSuper = usuario!.rol === 'superadmin';
  const { datos, error, recargar } = useDatos<Empresa[]>('/empresas');
  const [nueva, setNueva] = useState<DatosEmpresa | null>(null);
  const [err, setErr] = useState('');

  const crear = async () => {
    setErr('');
    try {
      await api('/empresas', { body: { ...normalizarEmpresa(nueva!), soloPruebas: nueva!.soloPruebas !== false } });
      setNueva(null);
      recargar();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const accion = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
      recargar();
    } catch (e) {
      alert((e as Error).message);
    }
  };

  const alternarPruebas = (e: Empresa) => {
    if (e.soloPruebas && !confirm(`¿Quitar el bloqueo de pruebas de ${e.razonSocial}? Podrá pasar a PRODUCCIÓN.`)) return;
    accion(() => api(`/empresas/${e.id}/solo-pruebas`, { method: 'PATCH', body: { soloPruebas: !e.soloPruebas } }));
  };

  return (
    <div>
      <div className="page-head">
        <h1>{esSuper ? 'Empresas clientes' : 'Mis empresas'}</h1>
        {esSuper && <button className="btn btn-primary" onClick={() => { setErr(''); setNueva({ ...EMPRESA_NUEVA }); }}>+ Nueva empresa</button>}
      </div>
      {esSuper && <Alerta tipo="info">Para asignar administradores o usuarios a una empresa, use la sección <Link to="/usuarios">Usuarios</Link>.</Alerta>}
      <Alerta>{error}</Alerta>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Empresa</th><th>RUC</th><th>Ambiente</th><th>Solo pruebas</th><th>Certificado</th><th className="num">Usuarios</th><th className="num">Documentos</th><th>Estado</th><th></th></tr></thead>
          <tbody>
            {datos?.map((e) => (
              <tr key={e.id}>
                <td>{e.razonSocial}{e.id === empresaSeleccionada && <span className="muted"> (actual)</span>}</td>
                <td className="mono">{e.ruc}-{e.dv}</td>
                <td><span className={`amb ${e.ambiente}`}>{e.ambiente === 'prod' ? 'Producción' : 'Pruebas'}</span></td>
                <td>
                  <input type="checkbox" checked={e.soloPruebas} disabled={!esSuper} onChange={() => alternarPruebas(e)} aria-label={`Solo pruebas ${e.razonSocial}`} style={{ width: 'auto' }} />
                </td>
                <td>{e.tieneCertificado ? <span className="badge b-ok">Cargado</span> : <span className="badge b-warn">Falta</span>}</td>
                <td className="num">{e._count?.usuarios ?? 0}</td>
                <td className="num">{e._count?.documentos ?? 0}</td>
                <td><span className={`badge ${e.activa ? 'b-ok' : 'b-mute'}`}>{e.activa ? 'Activa' : 'Inactiva'}</span></td>
                <td>
                  <div className="acciones">
                    <button className="btn btn-sm" disabled={e.id === empresaSeleccionada} onClick={() => seleccionarEmpresa(e.id)}>Trabajar con esta</button>
                    {esSuper && (
                      <button className="btn btn-sm" onClick={() => accion(() => api(`/empresas/${e.id}/activa`, { method: 'PATCH', body: { activa: !e.activa } }))}>
                        {e.activa ? 'Desactivar' : 'Activar'}
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {datos && !datos.length && <div className="vacio">Todavía no hay empresas.</div>}
      </div>

      {nueva && (
        <Modal titulo="Nueva empresa" onCerrar={() => setNueva(null)}>
          <Alerta>{err}</Alerta>
          <label className="check" style={{ marginBottom: 12 }}>
            <input type="checkbox" checked={nueva.soloPruebas !== false} onChange={(e) => setNueva({ ...nueva, soloPruebas: e.target.checked, ambiente: e.target.checked ? 'test' : nueva.ambiente })} />
            Solo ambiente de pruebas
          </label>
          <FormEmpresa datos={nueva} onChange={setNueva} />
          <p className="muted" style={{ marginTop: 12 }}>Después de crearla, asigne sus administradores y usuarios en la sección Usuarios.</p>
          <div className="modal-pie">
            <button className="btn" onClick={() => setNueva(null)}>Cancelar</button>
            <button className="btn btn-primary" onClick={crear}>Crear empresa</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
