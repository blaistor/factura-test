import { useEffect, useState, type ReactNode } from 'react';
import { api } from '../api';
import { Alerta, Modal } from '../componentes';
import { moneda } from '../formato';
import type { Documento } from '../tipos';

export const MOTIVOS_NC: Record<number, string> = {
  2: 'Devolución',
  1: 'Devolución y ajuste de precios',
  3: 'Descuento',
  4: 'Bonificación',
  8: 'Ajuste de precio',
  5: 'Crédito incobrable',
  6: 'Recupero de costo',
  7: 'Recupero de gasto',
};

/** Ventana (desde Documentos) o tarjeta en la página Nueva nota de crédito. */
function Contenedor({ enLinea, titulo, onCerrar, children }: { enLinea: boolean; titulo: string; onCerrar: () => void; children: ReactNode }) {
  if (!enLinea) return <Modal titulo={titulo} onCerrar={onCerrar}>{children}</Modal>;
  return <div className="card"><h2>{titulo}</h2>{children}</div>;
}

interface ItemFactura {
  codigo: string;
  descripcion: string;
  cantidad: number;
  precioUnitario: number;
  descuentoUnitario: number;
  tasaIva: number;
}
interface Acreditable {
  numeroCompleto: string;
  moneda: string;
  receptorNombre: string;
  totalGeneral: number;
  acreditado: number;
  disponible: number;
  items: ItemFactura[];
  notas: { id: string; numeroCompleto: string; estado: string; totalGeneral: number }[];
}
interface Linea {
  incluir: boolean;
  cantidad: string;
  precio: string;
}

/** Formulario de nota de crédito sobre una factura aprobada. */
export function NotaCreditoModal({ factura, onCerrar, onEmitida, enLinea = false }: { factura: Pick<Documento, 'id' | 'numeroCompleto'>; onCerrar: () => void; onEmitida: (msg: string) => void; enLinea?: boolean }) {
  const [datos, setDatos] = useState<Acreditable | null>(null);
  const [lineas, setLineas] = useState<Linea[]>([]);
  const [motivo, setMotivo] = useState(2);
  const [info, setInfo] = useState('');
  const [err, setErr] = useState('');
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    api<Acreditable>(`/documentos/${factura.id}/acreditable`)
      .then((d) => {
        setDatos(d);
        setLineas(d.items.map((it) => ({ incluir: true, cantidad: String(it.cantidad), precio: String(it.precioUnitario) })));
      })
      .catch((e) => setErr((e as Error).message));
  }, [factura.id]);

  const dec = datos?.moneda === 'PYG' ? 0 : 2;
  const redondo = (n: number) => Math.round(n * 10 ** dec) / 10 ** dec;
  const totalLinea = (it: ItemFactura, l: Linea) => {
    const precio = Number(l.precio);
    const desc = precio === it.precioUnitario ? it.descuentoUnitario : 0;
    return redondo((precio - desc) * Number(l.cantidad));
  };
  const total = datos ? redondo(datos.items.reduce((a, it, i) => a + (lineas[i]?.incluir ? totalLinea(it, lineas[i]) : 0), 0)) : 0;
  const cambiar = (i: number, cambio: Partial<Linea>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...cambio } : l)));

  const invalido =
    !datos ||
    !lineas.some((l) => l.incluir) ||
    lineas.some((l, i) => l.incluir && (!(Number(l.cantidad) > 0) || Number(l.cantidad) > datos.items[i].cantidad || !(Number(l.precio) > 0) || Number(l.precio) > datos.items[i].precioUnitario)) ||
    total > datos.disponible + 0.001;

  const emitir = async () => {
    setErr('');
    setEnviando(true);
    try {
      const items = lineas
        .map((l, indice) => ({ l, indice }))
        .filter(({ l }) => l.incluir)
        .map(({ l, indice }) => ({
          indice,
          cantidad: Number(l.cantidad),
          ...(Number(l.precio) !== datos!.items[indice].precioUnitario ? { precioUnitario: Number(l.precio) } : {}),
        }));
      const r = await api<Documento>('/documentos/notas-credito', {
        body: { documentoOrigenId: factura.id, motivo, items, infoAdicional: info.trim() || undefined, enviar: true },
      });
      onEmitida(`Nota de crédito ${r.numeroCompleto}: ${r.estado}${r.mensajeRespuesta ? ` — ${r.mensajeRespuesta}` : ''}`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Contenedor enLinea={enLinea} titulo={`Nota de crédito · factura ${factura.numeroCompleto}`} onCerrar={onCerrar}>
      {err && <Alerta>{err}</Alerta>}
      {!datos ? (
        !err && <div className="vacio">Cargando…</div>
      ) : (
        <div className="stack" style={{ gap: 14 }}>
          <div className="muted">
            Cliente: <strong>{datos.receptorNombre}</strong> · Factura: {moneda(datos.totalGeneral, datos.moneda)}
            {datos.acreditado > 0 && <> · Ya acreditado: {moneda(datos.acreditado, datos.moneda)}</>} · Saldo:{' '}
            <strong>{moneda(datos.disponible, datos.moneda)}</strong>
          </div>
          {datos.notas.length > 0 && (
            <div className="muted" style={{ fontSize: 12.5 }}>
              Notas anteriores: {datos.notas.map((n) => `${n.numeroCompleto} (${n.estado}, ${moneda(n.totalGeneral, datos.moneda)})`).join(' · ')}
            </div>
          )}
          <div className="form-grid">
            <label className="f">
              Motivo
              <select value={motivo} onChange={(e) => setMotivo(Number(e.target.value))}>
                {Object.entries(MOTIVOS_NC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>
            <label className="f">
              Observación <span className="h">opcional</span>
              <input value={info} onChange={(e) => setInfo(e.target.value)} placeholder="ej: devolución por falla" />
            </label>
          </div>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th></th><th>Producto</th><th className="num">Facturado</th><th className="num">Cantidad a acreditar</th><th className="num">Precio unit.</th><th className="num">IVA</th><th className="num">Total</th></tr>
              </thead>
              <tbody>
                {datos.items.map((it, i) => {
                  const l = lineas[i];
                  return (
                    <tr key={i} style={{ opacity: l?.incluir ? 1 : 0.5 }}>
                      <td><input type="checkbox" checked={!!l?.incluir} onChange={(e) => cambiar(i, { incluir: e.target.checked })} aria-label={`Incluir ${it.descripcion}`} /></td>
                      <td>{it.descripcion}<div className="muted mono" style={{ fontSize: 11.5 }}>{it.codigo}</div></td>
                      <td className="num">{it.cantidad}</td>
                      <td className="num"><input type="number" min={0} max={it.cantidad} step="any" style={{ width: 90 }} disabled={!l?.incluir} value={l?.cantidad ?? ''} onChange={(e) => cambiar(i, { cantidad: e.target.value })} /></td>
                      <td className="num"><input type="number" min={0} max={it.precioUnitario} step="any" style={{ width: 110 }} disabled={!l?.incluir} value={l?.precio ?? ''} onChange={(e) => cambiar(i, { precio: e.target.value })} /></td>
                      <td className="num">{it.tasaIva ? `${it.tasaIva}%` : 'Exento'}</td>
                      <td className="num">{l?.incluir ? moneda(totalLinea(it, l), datos.moneda) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="totales">
            <div className="tg">Total a acreditar: {moneda(total, datos.moneda)}</div>
            {total > datos.disponible + 0.001 && <span className="badge b-err">Supera el saldo de la factura</span>}
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12.5 }}>
            Se emite con el timbrado y punto de expedición de notas de crédito y se envía a SIFEN. La cantidad y el precio no pueden superar lo facturado.
          </p>
        </div>
      )}
      <div className="modal-pie">
        <button className="btn" onClick={onCerrar}>{enLinea ? 'Elegir otra factura' : 'Cancelar'}</button>
        <button className="btn btn-primary" disabled={invalido || enviando} onClick={emitir}>{enviando ? 'Enviando…' : 'Emitir y enviar a SIFEN'}</button>
      </div>
    </Contenedor>
  );
}
