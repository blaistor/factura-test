import { useMemo, useState } from 'react';
import { api } from '../api';
import { Alerta, Modal, useDatos } from '../componentes';
import { fechaHoraPy } from '../formato';
import type { Timbrado } from '../tipos';
import { TIPOS_DOC } from './TimbradosHabilitados';

interface Inutilizacion {
  id: string;
  createdAt: string;
  timbrado: string;
  establecimiento: string;
  puntoExpedicion: string;
  tipoDocumento: number;
  desde: number;
  hasta: number;
  motivo: string;
  estado: 'enviando' | 'aprobado' | 'rechazado' | 'error';
  codigo?: string | null;
  mensaje?: string | null;
}

const ESTADO: Record<Inutilizacion['estado'], [string, string]> = {
  enviando: ['Enviando', 'b-info'],
  aprobado: ['Aprobado', 'b-ok'],
  rechazado: ['Rechazado', 'b-err'],
  error: ['Error de envío', 'b-err'],
};

const n7 = (n: number) => String(n).padStart(7, '0');

/** Rangos de números inutilizados ante SIFEN (evento de inutilización). */
export function Inutilizaciones() {
  const { datos, error, recargar } = useDatos<Inutilizacion[]>('/inutilizaciones');
  const { datos: rangos } = useDatos<Timbrado[]>('/timbrados');
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'err'; txt: string } | null>(null);
  const [form, setForm] = useState<{ timbradoId: string; desde: string; hasta: string; motivo: string } | null>(null);
  const [errModal, setErrModal] = useState('');
  const [enviando, setEnviando] = useState(false);
  const elegido = useMemo(() => rangos?.find((r) => r.id === form?.timbradoId), [rangos, form?.timbradoId]);

  const enviar = async () => {
    if (!form || !elegido) return;
    const cant = Number(form.hasta) - Number(form.desde) + 1;
    const caja = `${elegido.establecimiento}-${elegido.puntoExpedicion}`;
    if (!confirm(`Se informará a SIFEN que los números ${caja}-${n7(Number(form.desde))} a ${caja}-${n7(Number(form.hasta))} (${cant}) de ${TIPOS_DOC[elegido.tipoDocumento]} no se usarán. No se puede deshacer. ¿Continuar?`)) return;
    setErrModal('');
    setEnviando(true);
    try {
      const r = await api<Inutilizacion>('/inutilizaciones', { body: { timbradoId: form.timbradoId, desde: Number(form.desde), hasta: Number(form.hasta), motivo: form.motivo } });
      setForm(null);
      setMsg(r.estado === 'aprobado'
        ? { tipo: 'ok', txt: `Rango inutilizado: ${caja}-${n7(r.desde)} a ${n7(r.hasta)}` }
        : { tipo: 'err', txt: `SIFEN no aprobó la inutilización${r.codigo ? ` (${r.codigo})` : ''}: ${r.mensaje ?? r.estado}` });
      recargar();
    } catch (e) {
      setErrModal((e as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  const valido = form && form.timbradoId && Number(form.desde) >= 1 && Number(form.hasta) >= Number(form.desde) && form.motivo.trim().length >= 5;

  return (
    <div>
      <div className="page-head">
        <h1>Rangos inutilizados</h1>
        <button className="btn btn-primary" onClick={() => { setErrModal(''); setForm({ timbradoId: '', desde: '', hasta: '', motivo: '' }); }}>
          + Inutilizar números
        </button>
      </div>
      <p className="muted" style={{ marginTop: 0 }}>
        Números que no se van a usar (saltos de numeración o documentos rechazados): se informan a SIFEN y ya no se pueden emitir.
        Los números de documentos aprobados no se inutilizan: se cancelan.
      </p>
      <Alerta>{error}</Alerta>
      {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}
      {datos && !datos.length && <div className="vacio">No hay rangos inutilizados.</div>}
      {!!datos?.length && (
        <div className="table-wrap card">
          <table>
            <thead>
              <tr><th>Fecha</th><th>Tipo</th><th>Timbrado</th><th>Números</th><th className="num">Cantidad</th><th>Motivo</th><th>Estado</th></tr>
            </thead>
            <tbody>
              {datos.map((i) => {
                const caja = `${i.establecimiento}-${i.puntoExpedicion}`;
                return (
                  <tr key={i.id}>
                    <td>{fechaHoraPy(i.createdAt)}</td>
                    <td>{TIPOS_DOC[i.tipoDocumento] ?? i.tipoDocumento}</td>
                    <td className="mono">{i.timbrado}</td>
                    <td className="mono">{caja}-{n7(i.desde)}{i.hasta !== i.desde && <> a {n7(i.hasta)}</>}</td>
                    <td className="num">{i.hasta - i.desde + 1}</td>
                    <td>{i.motivo}</td>
                    <td>
                      <span className={`badge ${ESTADO[i.estado]?.[1] ?? 'b-mute'}`}>{ESTADO[i.estado]?.[0] ?? i.estado}</span>
                      {i.estado !== 'aprobado' && i.mensaje && <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>{i.codigo ? `${i.codigo} · ` : ''}{i.mensaje}</div>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {form && (
        <Modal titulo="Inutilizar números" onCerrar={() => setForm(null)}>
          {errModal && <Alerta>{errModal}</Alerta>}
          <div className="form-grid">
            <label className="f" style={{ gridColumn: '1 / -1' }}>
              Caja y tipo de documento
              <select value={form.timbradoId} onChange={(e) => setForm({ ...form, timbradoId: e.target.value })}>
                <option value="">Elegir…</option>
                {rangos?.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.establecimiento}-{r.puntoExpedicion} · {TIPOS_DOC[r.tipoDocumento] ?? r.tipoDocumento} · timbrado {r.numero} (último N° {r.ultimoNumero}){r.activo ? '' : ' · inactivo'}
                  </option>
                ))}
              </select>
            </label>
            <label className="f">
              Desde el número
              <input type="number" min={elegido?.rangoDesde ?? 1} max={elegido?.rangoHasta} value={form.desde} onChange={(e) => setForm({ ...form, desde: e.target.value, hasta: form.hasta || e.target.value })} />
            </label>
            <label className="f">
              Hasta el número <span className="h">igual a “desde” para uno solo</span>
              <input type="number" min={form.desde || 1} max={elegido?.rangoHasta} value={form.hasta} onChange={(e) => setForm({ ...form, hasta: e.target.value })} />
            </label>
            <label className="f" style={{ gridColumn: '1 / -1' }}>
              Motivo <span className="h">5 a 500 caracteres</span>
              <input value={form.motivo} maxLength={500} onChange={(e) => setForm({ ...form, motivo: e.target.value })} placeholder="Ej.: documento rechazado por SIFEN / número salteado" />
            </label>
          </div>
          <div className="modal-pie">
            <button className="btn" onClick={() => setForm(null)}>Cancelar</button>
            <button className="btn btn-primary" disabled={!valido || enviando} onClick={enviar}>{enviando ? 'Enviando a SIFEN…' : 'Inutilizar'}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
