import { Link } from 'react-router-dom';
import { Alerta, EstadoBadge, useDatos } from '../componentes';
import { TIPO_DOCUMENTO, fechaHoraPy, moneda, numero } from '../formato';
import type { Documento } from '../tipos';

interface Resumen {
  porEstado: Record<string, number>;
  mes: { cantidad: number; total: number; iva: number };
  mesUsd?: { cantidad: number; total: number; iva: number };
  recientes: Documento[];
}

export function Inicio() {
  const { datos, error } = useDatos<Resumen>('/dashboard');
  const e = datos?.porEstado ?? {};
  const pendientes = (e.generado ?? 0) + (e.error_envio ?? 0);
  return (
    <div className="stack">
      <div className="page-head">
        <h1>Inicio</h1>
        <Link className="btn btn-primary" to="/nueva">+ Nueva factura</Link>
      </div>
      <Alerta>{error}</Alerta>
      <div className="grid-4 stats">
        <div className="card stat"><div className="lbl" title="Facturas y notas de débito, menos notas de crédito (en guaraníes)">Facturado este mes (neto)</div><div className="val">{moneda(datos?.mes.total ?? 0)}</div>{datos?.mesUsd?.cantidad || datos?.mesUsd?.total ? <div className="muted" style={{ fontSize: 13 }}>+ {moneda(datos.mesUsd.total, 'USD')} en dólares</div> : null}</div>
        <div className="card stat"><div className="lbl" title="Neto de notas de crédito">IVA del mes (neto)</div><div className="val">{moneda(datos?.mes.iva ?? 0)}</div>{datos?.mesUsd?.iva ? <div className="muted" style={{ fontSize: 13 }}>+ {moneda(datos.mesUsd.iva, 'USD')} en dólares</div> : null}</div>
        <div className="card stat"><div className="lbl">Aprobados por SIFEN</div><div className="val">{numero((e.aprobado ?? 0) + (e.aprobado_obs ?? 0))}</div></div>
        <div className="card stat"><div className="lbl">Pendientes / rechazados</div><div className="val">{numero(pendientes)} / {numero(e.rechazado ?? 0)}</div></div>
      </div>
      <div className="card">
        <h2>Últimos documentos</h2>
        {datos?.recientes.length ? (
          <div className="table-wrap">
            <table>
              <thead><tr><th>Tipo</th><th>Número</th><th>Fecha</th><th>Cliente</th><th className="num">Total</th><th>Estado</th></tr></thead>
              <tbody>
                {datos.recientes.map((d) => (
                  <tr key={d.id}>
                    <td><span className={`tipo-doc t${d.tipoDocumento}`}>{TIPO_DOCUMENTO[d.tipoDocumento] ?? 'Documento'}</span></td>
                    <td className="mono">{d.numeroCompleto}</td>
                    <td>{fechaHoraPy(d.fechaEmision)}</td>
                    <td>{d.receptorNombre}</td>
                    <td className="num">{d.tipoDocumento === 7 ? <span className="muted" title="La nota de remisión no tiene montos">—</span> : moneda(d.totalGeneral, d.moneda)}</td>
                    <td><EstadoBadge estado={d.estado} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="vacio">Todavía no hay documentos emitidos.</div>
        )}
      </div>
    </div>
  );
}
