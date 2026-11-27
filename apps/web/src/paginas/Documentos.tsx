import { useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { abrirArchivo, api } from '../api';
import { Alerta, EstadoBadge, Modal, NOMBRES_ESTADO, useDatos , useDemorado } from '../componentes';
import { TIPO_DOCUMENTO as TIPO_CORTO, cdcCorto, fechaHoraPy, moneda } from '../formato';
import type { Documento } from '../tipos';
import type { Plantilla } from './Plantillas';
import { NotaCreditoModal } from './NotaCredito';

/** Factura a consumidor final sin identificar: SIFEN rechaza notas de crédito sobre ella (1331). */
const sinReceptor = (d: Documento) => d.receptorDoc === '0';

export function Documentos() {
  const [filtro, setFiltro] = useState({ q: '', estado: '', tipo: '', establecimiento: '', punto: '', desde: '', hasta: '' });
  // Los textos se consultan cuando se deja de escribir (300 ms), no en cada tecla
  const filtroDemorado = useDemorado(filtro);
  const qs = new URLSearchParams(Object.entries(filtroDemorado).filter(([, v]) => v)).toString();
  const { datos, error, cargando, recargar } = useDatos<Documento[]>(`/documentos${qs ? `?${qs}` : ''}`);
  const nav = useNavigate();
  const aviso = (useLocation().state as { aviso?: string } | null)?.aviso;
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'err'; txt: string } | null>(aviso ? { tipo: /aprobado/.test(aviso) ? 'ok' : 'err', txt: aviso } : null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [cancelar, setCancelar] = useState<Documento | null>(null);
  const plantillas = useDatos<Plantilla[]>('/plantillas');
  const [plantillaId, setPlantillaId] = useState('');
  const kude = (d: Documento) => abrirArchivo(`/documentos/${d.id}/kude${plantillaId ? `?plantilla=${plantillaId}` : ''}`);
  const [motivo, setMotivo] = useState('');
  // Corregir y reenviar un documento rechazado
  const [corregir, setCorregir] = useState<Documento | null>(null);
  const [notaDe, setNotaDe] = useState<Documento | null>(null);
  const [nuevoRec, setNuevoRec] = useState<{ cambiar: boolean; ruc: string; razonSocial: string }>({ cambiar: false, ruc: '', razonSocial: '' });
  const confirmarCorreccion = () => {
    const d = corregir!;
    setCorregir(null);
    const [ruc, dv] = nuevoRec.ruc.trim().split('-');
    const receptor = nuevoRec.cambiar
      ? { contribuyente: true, tipoOperacion: 1, tipoContribuyente: Number(ruc) >= 80000000 ? 2 : 1, ruc, ...(dv ? { dv: Number(dv) } : {}), razonSocial: nuevoRec.razonSocial.trim() }
      : undefined;
    accion(d.id, async () => {
      const r = await api<Documento>(`/documentos/${d.id}/regenerar`, { body: { receptor, enviar: true } });
      return `${d.numeroCompleto} corregido y reenviado: ${NOMBRES_ESTADO[r.estado]?.[0] ?? r.estado}${r.mensajeRespuesta ? ` — ${r.mensajeRespuesta}` : ''}`;
    });
  };

  const accion = async (id: string, fn: () => Promise<string>) => {
    setOcupado(id);
    setMsg(null);
    try {
      setMsg({ tipo: 'ok', txt: await fn() });
      await recargar();
    } catch (e) {
      setMsg({ tipo: 'err', txt: (e as Error).message });
    } finally {
      setOcupado(null);
    }
  };

  const enviar = (d: Documento) =>
    accion(d.id, async () => {
      const r = await api<Documento>(`/documentos/${d.id}/enviar`, { method: 'POST' });
      return `${d.numeroCompleto}: ${NOMBRES_ESTADO[r.estado]?.[0] ?? r.estado}${r.mensajeRespuesta ? ` — ${r.mensajeRespuesta}` : ''}`;
    });

  const consultar = (d: Documento) =>
    accion(d.id, async () => {
      const r = await api<{ codigo?: string; mensaje?: string }>(`/documentos/${d.id}/consultar`, { method: 'POST' });
      return `Consulta SIFEN ${d.numeroCompleto}: ${r.codigo ?? ''} ${r.mensaje ?? ''}`;
    });

  // Envío del KuDE y el XML por correo (vacío = al correo del cliente)
  const porCorreo = (d: Documento) => {
    const para = prompt(`Enviar ${d.numeroCompleto} por correo.\nDestinatarios separados por coma (vacío = correo del cliente):`, d.correoPara ?? '');
    if (para === null) return;
    accion(d.id, async () => {
      const r = await api<Documento>(`/documentos/${d.id}/correo`, { body: para.trim() ? { para } : {} });
      if (r.correoEstado === 'enviado') return `${d.numeroCompleto} enviado por correo a ${r.correoPara}`;
      throw new Error(`${d.numeroCompleto}: ${r.correoMensaje ?? 'no se pudo enviar el correo'}`);
    });
  };

  const confirmarCancelacion = () => {
    const d = cancelar!;
    setCancelar(null);
    accion(d.id, async () => {
      const r = await api<{ estado: string; mensaje?: string }>(`/documentos/${d.id}/cancelar`, { body: { motivo } });
      setMotivo('');
      return `Cancelación ${d.numeroCompleto}: ${r.estado}${r.mensaje ? ` — ${r.mensaje}` : ''}`;
    });
  };

  return (
    <div>
      <div className="page-head"><h1>Documentos electrónicos</h1></div>
      <div className="filtros">
        <input
          placeholder="Buscar cliente, RUC, número o CDC"
          title="No distingue mayúsculas. El número puede ir en partes: 002-0000003, 002-3 o 1-2-3"
          value={filtro.q}
          onChange={(e) => setFiltro({ ...filtro, q: e.target.value })}
          style={{ minWidth: 240 }}
        />
        <select value={filtro.tipo} onChange={(e) => setFiltro({ ...filtro, tipo: e.target.value })} aria-label="Tipo de comprobante">
          <option value="">Todos los tipos</option>
          {Object.entries(TIPO_CORTO).filter(([k]) => ['1', '5', '7'].includes(k)).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
        </select>
        <select value={filtro.estado} onChange={(e) => setFiltro({ ...filtro, estado: e.target.value })} aria-label="Estado">
          <option value="">Todos los estados</option>
          {Object.entries(NOMBRES_ESTADO).map(([k, [t]]) => <option key={k} value={k}>{t}</option>)}
        </select>
        <input placeholder="Establec." inputMode="numeric" maxLength={3} value={filtro.establecimiento} onChange={(e) => setFiltro({ ...filtro, establecimiento: e.target.value.replace(/\D/g, '') })} aria-label="Establecimiento" title="Establecimiento, ej: 001 o 1" style={{ minWidth: 0, width: 96 }} />
        <input placeholder="Punto exp." inputMode="numeric" maxLength={3} value={filtro.punto} onChange={(e) => setFiltro({ ...filtro, punto: e.target.value.replace(/\D/g, '') })} aria-label="Punto de expedición" title="Punto de expedición, ej: 002 o 2" style={{ minWidth: 0, width: 104 }} />
        <input type="date" value={filtro.desde} onChange={(e) => setFiltro({ ...filtro, desde: e.target.value })} aria-label="Desde" title="Desde" />
        <input type="date" value={filtro.hasta} onChange={(e) => setFiltro({ ...filtro, hasta: e.target.value })} aria-label="Hasta" title="Hasta" />
        {Object.values(filtro).some(Boolean) && (
          <button className="btn btn-ghost" onClick={() => setFiltro({ q: '', estado: '', tipo: '', establecimiento: '', punto: '', desde: '', hasta: '' })}>Limpiar filtros</button>
        )}
        <select value={plantillaId} onChange={(e) => setPlantillaId(e.target.value)} aria-label="Plantilla de impresión" title="Plantilla para el PDF">
          <option value="">PDF: plantilla por defecto</option>
          {plantillas.datos?.map((p) => (
            <option key={p.id} value={p.id}>PDF: {p.nombre} ({p.formato === 'A4' ? 'A4' : 'Ticket'})</option>
          ))}
        </select>
      </div>
      <Alerta>{error}</Alerta>
      {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr><th>Número</th><th>Fecha</th><th>Cliente</th><th>CDC</th><th className="num">Total</th><th>Estado</th><th></th></tr>
          </thead>
          <tbody>
            {datos?.map((d) => (
              <tr key={d.id}>
                <td>
                  <span className="mono">{d.numeroCompleto}</span>
                  <div className={d.tipoDocumento === 5 ? 'badge b-info' : 'muted'} style={{ fontSize: 11.5, marginTop: 2 }}>
                    {TIPO_CORTO[d.tipoDocumento] ?? 'Documento'}
                    {d.documentoOrigenId && <> de {d.origenNumero ?? 'factura'}</>}
                  </div>
                </td>
                <td>{fechaHoraPy(d.fechaEmision)}</td>
                <td>{d.receptorNombre}<div className="muted" style={{ fontSize: 12 }}>{d.receptorDoc}</div></td>
                <td className="mono" title={d.cdc}>{cdcCorto(d.cdc)}</td>
                <td className="num">{d.tipoDocumento === 7 ? <span className="muted" title="La nota de remisión no tiene montos">—</span> : moneda(d.totalGeneral, d.moneda)}</td>
                <td>
                  <EstadoBadge estado={d.estado} />
                  {d.mensajeRespuesta && <div className="muted" style={{ fontSize: 11.5, maxWidth: 220 }}>{d.mensajeRespuesta}</div>}
                  {d.correoEstado && (
                    <div className={d.correoEstado === 'enviado' ? 'muted' : 'badge b-warn'} style={{ fontSize: 11.5, marginTop: 2, maxWidth: 220 }} title={d.correoMensaje ?? d.correoPara ?? ''}>
                      {d.correoEstado === 'enviado' ? `✉ Enviado a ${d.correoPara}` : d.correoEstado === 'sin_correo' ? '✉ Cliente sin correo' : '✉ Error al enviar el correo'}
                    </div>
                  )}
                </td>
                <td>
                  <div className="acciones">
                    <button className="btn btn-sm" onClick={() => kude(d)}>KuDE (PDF)</button>
                    <button className="btn btn-sm" onClick={() => abrirArchivo(`/documentos/${d.id}/xml`, `${d.cdc}.xml`)}>XML</button>
                    {['generado', 'rechazado', 'error_envio', 'enviado'].includes(d.estado) && (
                      <button className="btn btn-sm btn-primary" disabled={ocupado === d.id} onClick={() => enviar(d)}>Enviar a SIFEN</button>
                    )}
                    {d.estado === 'en_lote' && (
                      <button className="btn btn-sm btn-primary" disabled={ocupado === d.id} title="Consulta en SIFEN el resultado del lote (no reenvía)" onClick={() => enviar(d)}>Ver resultado del lote</button>
                    )}
                    {['rechazado', 'error_envio'].includes(d.estado) && (
                      <button className="btn btn-sm" disabled={ocupado === d.id} title="Regenera y firma de nuevo el XML (mismo número y CDC) y lo reenvía" onClick={() => { setNuevoRec({ cambiar: false, ruc: '', razonSocial: '' }); setCorregir(d); }}>
                        Corregir y reenviar
                      </button>
                    )}
                    {d.estado !== 'generado' && (
                      <button className="btn btn-sm" disabled={ocupado === d.id} onClick={() => consultar(d)}>Consultar</button>
                    )}
                    {d.tipoDocumento === 1 && ['aprobado', 'aprobado_obs'].includes(d.estado) && (
                      <button className="btn btn-sm" disabled={ocupado === d.id || sinReceptor(d)} title={sinReceptor(d) ? 'SIFEN no acepta notas de crédito sobre facturas a "Sin Nombre": cancele la factura y emítala con el cliente identificado' : undefined} onClick={() => setNotaDe(d)}>Nota de crédito</button>
                    )}
                    {d.tipoDocumento === 1 && ['aprobado', 'aprobado_obs'].includes(d.estado) && (
                      <button className="btn btn-sm" onClick={() => nav(`/remision?factura=${d.id}`)}>Remisión</button>
                    )}
                    {['aprobado', 'aprobado_obs'].includes(d.estado) && (
                      <button className="btn btn-sm" disabled={ocupado === d.id} title="Enviar el KuDE (PDF) y el XML por correo" onClick={() => porCorreo(d)}>Correo</button>
                    )}
                    {['aprobado', 'aprobado_obs'].includes(d.estado) && (
                      <button className="btn btn-sm btn-danger" disabled={ocupado === d.id} onClick={() => setCancelar(d)}>Cancelar</button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!cargando && !datos?.length && <div className="vacio">No hay documentos con esos filtros.</div>}
      </div>

      {notaDe && (
        <NotaCreditoModal
          factura={notaDe}
          onCerrar={() => setNotaDe(null)}
          onEmitida={(txt) => {
            setNotaDe(null);
            setMsg({ tipo: /aprobado/.test(txt) ? 'ok' : 'err', txt });
            recargar();
          }}
        />
      )}

      {corregir && (
        <Modal titulo={`Corregir y reenviar ${corregir.numeroCompleto}`} onCerrar={() => setCorregir(null)}>
          {corregir.mensajeRespuesta && <Alerta>Motivo del rechazo: {corregir.codigoRespuesta ? `${corregir.codigoRespuesta} — ` : ''}{corregir.mensajeRespuesta}</Alerta>}
          <p className="muted">
            Se vuelve a generar y firmar el XML con la versión actual del sistema, conservando el número, el CDC y los ítems, y se reenvía a SIFEN.
          </p>
          <label className="check">
            <input type="checkbox" checked={nuevoRec.cambiar} onChange={(e) => setNuevoRec({ ...nuevoRec, cambiar: e.target.checked })} />
            Cambiar el receptor (actual: {corregir.receptorNombre} · {corregir.receptorDoc})
          </label>
          {nuevoRec.cambiar && (
            <div className="form-grid" style={{ marginTop: 12 }}>
              <label className="f">RUC <span className="h">con o sin DV, ej: 3479296-1</span>
                <input value={nuevoRec.ruc} onChange={(e) => setNuevoRec({ ...nuevoRec, ruc: e.target.value })} />
              </label>
              <label className="f">Razón social
                <input value={nuevoRec.razonSocial} onChange={(e) => setNuevoRec({ ...nuevoRec, razonSocial: e.target.value })} />
              </label>
            </div>
          )}
          <div className="modal-pie">
            <button className="btn" onClick={() => setCorregir(null)}>Volver</button>
            <button className="btn btn-primary" disabled={nuevoRec.cambiar && (!/^\d{1,8}(-\d)?$/.test(nuevoRec.ruc.trim()) || !nuevoRec.razonSocial.trim())} onClick={confirmarCorreccion}>
              Corregir y reenviar
            </button>
          </div>
        </Modal>
      )}

      {cancelar && (
        <Modal titulo={`Cancelar ${cancelar.numeroCompleto}`} onCerrar={() => setCancelar(null)}>
          <p className="muted">Se enviará un evento de cancelación a SIFEN. Esta acción no se puede deshacer.</p>
          <label className="f">
            Motivo <span className="h">entre 5 y 500 caracteres</span>
            <textarea rows={3} value={motivo} onChange={(e) => setMotivo(e.target.value)} />
          </label>
          <div className="modal-pie">
            <button className="btn" onClick={() => setCancelar(null)}>Volver</button>
            <button className="btn btn-primary" disabled={motivo.trim().length < 5} onClick={confirmarCancelacion}>Enviar cancelación</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
