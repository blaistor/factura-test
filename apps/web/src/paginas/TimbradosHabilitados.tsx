import { useState } from 'react';
import { api } from '../api';
import { Alerta, Modal, useDatos } from '../componentes';
import { soloFecha } from '../formato';
import type { Timbrado } from '../tipos';

export const TIPOS_DOC: Record<number, string> = {
  1: 'Factura',
  4: 'Autofactura',
  5: 'Nota de crédito',
  6: 'Nota de débito',
  7: 'Nota de remisión',
};

type Rango = Timbrado & { documentos: number };
interface Habilitado {
  numero: string;
  fechaInicio: string;
  activo: boolean;
  documentos: number;
  rangos: Rango[];
}

interface FormRango {
  id?: string;
  tipoDocumento: number;
  establecimiento: string;
  puntoExpedicion: string;
  rangoDesde: number | string;
  rangoHasta: number | string;
  ultimoNumero?: number | string;
  activo: boolean;
  documentos?: number;
}

const RANGO_NUEVO: FormRango = { tipoDocumento: 1, establecimiento: '001', puntoExpedicion: '001', rangoDesde: 1, rangoHasta: 9999999, activo: true };
const pad3 = (v: string) => (/^\d{1,3}$/.test(v) ? v.padStart(3, '0') : v);

function CamposRango({ r, onChange, bloqueado }: { r: FormRango; onChange: (r: FormRango) => void; bloqueado?: boolean }) {
  return (
    <div className="form-grid">
      <label className="f">
        Tipo de documento
        <select value={r.tipoDocumento} disabled={bloqueado} onChange={(e) => onChange({ ...r, tipoDocumento: Number(e.target.value) })}>
          {Object.entries(TIPOS_DOC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
      </label>
      <label className="f">
        Establecimiento <span className="h">3 dígitos</span>
        <input value={r.establecimiento} disabled={bloqueado} maxLength={3} onChange={(e) => onChange({ ...r, establecimiento: e.target.value })} onBlur={(e) => onChange({ ...r, establecimiento: pad3(e.target.value) })} />
      </label>
      <label className="f">
        Punto de expedición <span className="h">3 dígitos</span>
        <input value={r.puntoExpedicion} disabled={bloqueado} maxLength={3} onChange={(e) => onChange({ ...r, puntoExpedicion: e.target.value })} onBlur={(e) => onChange({ ...r, puntoExpedicion: pad3(e.target.value) })} />
      </label>
      <label className="f">
        Rango desde
        <input type="number" min={1} value={r.rangoDesde} onChange={(e) => onChange({ ...r, rangoDesde: e.target.value })} />
      </label>
      <label className="f">
        Rango hasta
        <input type="number" min={1} max={9999999} value={r.rangoHasta} onChange={(e) => onChange({ ...r, rangoHasta: e.target.value })} />
      </label>
      {r.id && (
        <label className="f">
          Último número usado <span className="h">el próximo será +1</span>
          <input type="number" min={0} value={r.ultimoNumero ?? ''} onChange={(e) => onChange({ ...r, ultimoNumero: e.target.value })} />
        </label>
      )}
      <label className="check" style={{ alignSelf: 'end', paddingBottom: 8 }}>
        <input type="checkbox" checked={r.activo} onChange={(e) => onChange({ ...r, activo: e.target.checked })} /> Activo
      </label>
    </div>
  );
}

const cuerpoRango = (r: FormRango) => ({
  tipoDocumento: r.tipoDocumento,
  establecimiento: pad3(r.establecimiento),
  puntoExpedicion: pad3(r.puntoExpedicion),
  rangoDesde: Number(r.rangoDesde),
  rangoHasta: Number(r.rangoHasta),
  ...(r.id && r.ultimoNumero !== '' && r.ultimoNumero !== undefined ? { ultimoNumero: Number(r.ultimoNumero) } : {}),
  activo: r.activo,
});

/** Timbrados habilitados de la empresa, cada uno con sus rangos por establecimiento / punto / tipo. */
export function TimbradosHabilitados() {
  const { datos, error, recargar } = useDatos<Habilitado[]>('/timbrados/habilitados');
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'err'; txt: string } | null>(null);
  // Modal de timbrado: nuevo (con primer rango) o edición de cabecera
  const [cab, setCab] = useState<{ original?: string; numero: string; fechaInicio: string; rango: FormRango } | null>(null);
  // Modal de rango: alta o edición dentro de un timbrado
  const [rango, setRango] = useState<{ numero: string; r: FormRango } | null>(null);
  const [errModal, setErrModal] = useState('');

  const correr = async (fn: () => Promise<unknown>, ok: string, cerrar?: () => void) => {
    setErrModal('');
    try {
      await fn();
      cerrar?.();
      setMsg({ tipo: 'ok', txt: ok });
      recargar();
    } catch (e) {
      if (cerrar) setErrModal((e as Error).message);
      else setMsg({ tipo: 'err', txt: (e as Error).message });
    }
  };

  const guardarCabecera = () => {
    const c = cab!;
    const cuerpo = { numero: c.numero.trim(), fechaInicio: c.fechaInicio };
    return c.original
      ? correr(() => api(`/timbrados/habilitados/${c.original}`, { method: 'PUT', body: cuerpo }), 'Timbrado actualizado', () => setCab(null))
      : correr(() => api('/timbrados/habilitados', { body: { ...cuerpo, rango: cuerpoRango(c.rango) } }), 'Timbrado agregado', () => setCab(null));
  };

  const guardarRango = () => {
    const { numero, r } = rango!;
    return r.id
      ? correr(() => api(`/timbrados/rangos/${r.id}`, { method: 'PUT', body: cuerpoRango(r) }), 'Rango actualizado', () => setRango(null))
      : correr(() => api(`/timbrados/habilitados/${numero}/rangos`, { body: cuerpoRango(r) }), 'Rango agregado', () => setRango(null));
  };

  return (
    <div>
      <div className="page-head">
        <h1>Timbrados habilitados</h1>
        <button className="btn btn-primary" onClick={() => { setErrModal(''); setCab({ numero: '', fechaInicio: '', rango: { ...RANGO_NUEVO } }); }}>
          + Nuevo timbrado
        </button>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Los datos los otorga la DNIT en Marangatu. Cada timbrado tiene sus rangos de numeración por establecimiento, punto de expedición y tipo de documento.
      </p>
      <Alerta>{error}</Alerta>
      {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}
      {datos && !datos.length && <div className="vacio">Todavía no hay timbrados. Cargue el primero con “Nuevo timbrado”.</div>}

      <div className="stack">
        {datos?.map((t) => (
          <div key={t.numero} className="timbrado card">
            <div className="timbrado-cab">
              <div>
                <span className="muted">Timbrado N°</span> <strong className="mono" style={{ fontSize: 15 }}>{t.numero}</strong>
                <span className="muted" style={{ marginLeft: 14 }}>Inicio de vigencia:</span> {soloFecha(t.fechaInicio)}
                <span className={`badge ${t.activo ? 'b-ok' : 'b-mute'}`} style={{ marginLeft: 10 }}>{t.activo ? 'Activo' : 'Inactivo'}</span>
              </div>
              <div className="acciones">
                <button className="btn btn-sm" onClick={() => { setErrModal(''); setCab({ original: t.numero, numero: t.numero, fechaInicio: t.fechaInicio.slice(0, 10), rango: RANGO_NUEVO }); }}>Editar</button>
                <button className="btn btn-sm" onClick={() => correr(() => api(`/timbrados/habilitados/${t.numero}/activo`, { method: 'PATCH', body: { activo: !t.activo } }), t.activo ? 'Timbrado desactivado' : 'Timbrado activado')}>
                  {t.activo ? 'Desactivar' : 'Activar'}
                </button>
                {!t.documentos && (
                  <button className="btn btn-sm btn-danger" onClick={() => confirm(`¿Eliminar el timbrado ${t.numero} con todos sus rangos?`) && correr(() => api(`/timbrados/habilitados/${t.numero}`, { method: 'DELETE' }), 'Timbrado eliminado')}>
                    Eliminar
                  </button>
                )}
              </div>
            </div>
            <div className="table-wrap">
              <table>
                <thead>
                  <tr><th>Establecimiento</th><th>Punto de expedición</th><th>Tipo</th><th>Rango</th><th className="num">Último N°</th><th>Estado</th><th></th></tr>
                </thead>
                <tbody>
                  {t.rangos.map((r) => (
                    <tr key={r.id}>
                      <td className="mono">{r.establecimiento}</td>
                      <td className="mono">{r.puntoExpedicion}</td>
                      <td>{TIPOS_DOC[r.tipoDocumento] ?? r.tipoDocumento}</td>
                      <td className="mono">{r.rangoDesde}–{r.rangoHasta}</td>
                      <td className="num">{r.ultimoNumero}</td>
                      <td>
                        {r.ultimoNumero >= r.rangoHasta
                          ? <span className="badge b-err">Agotado</span>
                          : <span className={`badge ${r.activo ? 'b-ok' : 'b-mute'}`}>{r.activo ? 'Activo' : 'Inactivo'}</span>}
                      </td>
                      <td>
                        <div className="acciones">
                          <button className="btn btn-sm" onClick={() => { setErrModal(''); setRango({ numero: t.numero, r: { ...r } }); }}>Editar</button>
                          {!r.documentos && t.rangos.length > 1 && (
                            <button className="btn btn-sm btn-danger" onClick={() => confirm('¿Eliminar este rango?') && correr(() => api(`/timbrados/rangos/${r.id}`, { method: 'DELETE' }), 'Rango eliminado')}>
                              Eliminar
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => { setErrModal(''); setRango({ numero: t.numero, r: { ...RANGO_NUEVO } }); }}>
              + Agregar rango
            </button>
          </div>
        ))}
      </div>

      {cab && (
        <Modal titulo={cab.original ? `Editar timbrado ${cab.original}` : 'Nuevo timbrado'} onCerrar={() => setCab(null)}>
          {errModal && <Alerta>{errModal}</Alerta>}
          <div className="form-grid">
            <label className="f">
              Número de timbrado <span className="h">8 dígitos</span>
              <input value={cab.numero} maxLength={8} inputMode="numeric" onChange={(e) => setCab({ ...cab, numero: e.target.value })} />
            </label>
            <label className="f">
              Inicio de vigencia
              <input type="date" value={cab.fechaInicio} onChange={(e) => setCab({ ...cab, fechaInicio: e.target.value })} />
            </label>
          </div>
          {cab.original ? (
            <p className="muted">El cambio se aplica a todos los rangos de este timbrado. Los documentos ya emitidos conservan los datos con que se emitieron.</p>
          ) : (
            <>
              <h2 style={{ marginTop: 18 }}>Primer rango</h2>
              <CamposRango r={cab.rango} onChange={(r) => setCab({ ...cab, rango: r })} />
            </>
          )}
          <div className="modal-pie">
            <button className="btn" onClick={() => setCab(null)}>Cancelar</button>
            <button className="btn btn-primary" disabled={!cab.numero || !cab.fechaInicio} onClick={guardarCabecera}>Guardar</button>
          </div>
        </Modal>
      )}

      {rango && (
        <Modal titulo={`${rango.r.id ? 'Editar rango' : 'Agregar rango'} · timbrado ${rango.numero}`} onCerrar={() => setRango(null)}>
          {errModal && <Alerta>{errModal}</Alerta>}
          {!!rango.r.documentos && (
            <Alerta tipo="info">Este rango ya tiene documentos emitidos: solo se puede cambiar la numeración y el estado.</Alerta>
          )}
          <CamposRango r={rango.r} onChange={(r) => setRango({ ...rango, r })} bloqueado={!!rango.r.documentos} />
          <div className="modal-pie">
            <button className="btn" onClick={() => setRango(null)}>Cancelar</button>
            <button className="btn btn-primary" onClick={guardarRango}>Guardar</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
