import { useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Cargando, useDatos, useDemorado } from '../componentes';
import { fechaHoraPy, moneda } from '../formato';
import type { Documento } from '../tipos';
import { NotaCreditoModal } from './NotaCredito';

/** Nota de crédito desde el menú: primero se elige la factura aprobada, luego motivo e ítems. */
export function NuevaNotaCredito() {
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const facturaId = params.get('factura');
  const [q, setQ] = useState('');
  const qDemorado = useDemorado(q);
  const facturas = useDatos<Documento[]>(`/documentos?tipo=1${qDemorado.trim() ? `&q=${encodeURIComponent(qDemorado.trim())}` : ''}`);
  const aprobadas = (facturas.datos ?? []).filter((d) => ['aprobado', 'aprobado_obs'].includes(d.estado));
  const elegida = facturaId ? aprobadas.find((d) => d.id === facturaId) ?? { id: facturaId, numeroCompleto: '' } : null;

  return (
    <div className="stack">
      <div className="page-head"><h1>Nueva nota de crédito</h1></div>

      {elegida ? (
        <NotaCreditoModal
          enLinea
          factura={elegida}
          onCerrar={() => setParams({})}
          onEmitida={(aviso) => nav('/documentos', { state: { aviso } })}
        />
      ) : (
        <div className="card">
          <h2>1. Elija la factura a acreditar</h2>
          <p className="muted" style={{ marginTop: 0 }}>Solo facturas aprobadas por SIFEN. Busque por cliente, RUC o número (ej: 001-7).</p>
          <input placeholder="Buscar factura…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus style={{ marginBottom: 12 }} />
          {facturas.cargando && !facturas.datos ? (
            <Cargando />
          ) : !aprobadas.length ? (
            <div className="vacio">No hay facturas aprobadas{q ? ' con esa búsqueda' : ''}.</div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead><tr><th>Número</th><th>Fecha</th><th>Cliente</th><th className="num">Total</th><th></th></tr></thead>
                <tbody>
                  {aprobadas.map((d) => (
                    <tr key={d.id} style={{ cursor: d.receptorDoc === '0' ? 'default' : 'pointer' }} onClick={() => d.receptorDoc !== '0' && setParams({ factura: d.id })}>
                      <td className="mono">{d.numeroCompleto}</td>
                      <td>{fechaHoraPy(d.fechaEmision)}</td>
                      <td>{d.receptorNombre}<div className="muted" style={{ fontSize: 12 }}>{d.receptorDoc}</div></td>
                      <td className="num">{moneda(d.totalGeneral, d.moneda)}</td>
                      <td>
                        {d.receptorDoc === '0'
                          ? <span className="muted" style={{ fontSize: 12 }} title="SIFEN exige un receptor identificado para la nota de crédito">No admite (Sin Nombre)</span>
                          : <button className="btn btn-sm btn-primary">Elegir</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
