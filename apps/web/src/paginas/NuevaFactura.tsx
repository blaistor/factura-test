import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { Alerta, Modal, useDatos } from '../componentes';
import { moneda } from '../formato';
import type { Cliente, Producto, Timbrado } from '../tipos';

interface Linea {
  productoId: string;
  descripcion: string;
  cantidad: number;
  precioUnitario: number;
  descuentoUnitario: number;
  tasaIva: 0 | 5 | 10;
}

const lineaVacia = (): Linea => ({ productoId: '', descripcion: '', cantidad: 1, precioUnitario: 0, descuentoUnitario: 0, tasaIva: 10 });

type Moneda = 'PYG' | 'USD';
/** Guaraníes sin decimales; dólares con 2. */
const redondear = (n: number, m: Moneda) => (m === 'PYG' ? Math.round(n) : Math.round(n * 100) / 100);
const subtotal = (l: Linea, m: Moneda) => redondear((l.precioUnitario - l.descuentoUnitario) * l.cantidad, m);

/** Vista previa (el cálculo oficial lo hace el servidor). */
function totales(lineas: Linea[], m: Moneda) {
  let total = 0, iva5 = 0, iva10 = 0;
  for (const l of lineas) {
    const t = subtotal(l, m);
    total += t;
    if (l.tasaIva === 5) iva5 += t / 21;
    if (l.tasaIva === 10) iva10 += t / 11;
  }
  return { total: redondear(total, m), iva5: redondear(iva5, m), iva10: redondear(iva10, m) };
}

/** Crédito: fechas AAAA-MM-DD en hora de Paraguay (el servidor valida con la misma regla). */
const PLAZO_MAX = 3650;
const DIA = 86_400_000;
const hoyPy = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);
const sumarDias = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DIA).toISOString().slice(0, 10);
const diasHasta = (d: string) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.parse(`${hoyPy()}T00:00:00Z`)) / DIA);
const fechaLegible = (d: string) => d.split('-').reverse().join('/');
const PLAZOS_RAPIDOS = [15, 30, 60, 90];

/** Error del crédito o '' si está completo y coherente. */
function errorCredito(plazo: string, venc: string): string {
  if (!plazo && !venc) return 'Factura a crédito: indique el plazo en días o la fecha de vencimiento';
  const n = Number(plazo);
  if (!plazo || !Number.isInteger(n) || n < 1 || n > PLAZO_MAX) return `El plazo debe ser un número entero de 1 a ${PLAZO_MAX} días`;
  if (!venc || Number.isNaN(Date.parse(`${venc}T00:00:00Z`))) return 'Indique una fecha de vencimiento válida';
  if (diasHasta(venc) < 1) return 'El vencimiento debe ser posterior a hoy';
  if (diasHasta(venc) !== n) return 'El plazo y la fecha de vencimiento no coinciden';
  return '';
}

const TC_GUARDADO = 'kh.tipoCambioUSD';
const tcGuardado = () => {
  try {
    return localStorage.getItem(TC_GUARDADO) ?? '';
  } catch {
    return '';
  }
};

export function NuevaFactura() {
  const nav = useNavigate();
  const timbrados = useDatos<Timbrado[]>('/timbrados');
  const clientes = useDatos<Cliente[]>('/clientes');
  const productos = useDatos<Producto[]>('/productos');
  const [timbradoId, setTimbradoId] = useState('');
  const [clienteId, setClienteId] = useState('');
  const [condicion, setCondicion] = useState<1 | 2>(1);
  const [plazo, setPlazo] = useState('30');
  const [venc, setVenc] = useState(() => sumarDias(hoyPy(), 30));
  const [resumen, setResumen] = useState(false);
  const [tipoTransaccion, setTipoTransaccion] = useState(1);
  const [enviar, setEnviar] = useState(true);
  const [mon, setMon] = useState<Moneda>('PYG');
  const [tipoCambio, setTipoCambio] = useState(tcGuardado);
  const tc = Number(tipoCambio);
  const [lineas, setLineas] = useState<Linea[]>([lineaVacia()]);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const activos = timbrados.datos?.filter((t) => t.activo && t.tipoDocumento === 1 && t.ultimoNumero < t.rangoHasta) ?? [];
  const cambiar = (i: number, cambio: Partial<Linea>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...cambio } : l)));
  const elegirProducto = (i: number, id: string) => {
    const p = productos.datos?.find((x) => x.id === id);
    // El catálogo está en guaraníes: en dólares se convierte con el tipo de cambio (se puede editar)
    const precio = p && mon === 'USD' ? (tc > 0 ? redondear(p.precio / tc, 'USD') : 0) : p?.precio ?? 0;
    cambiar(i, p ? { productoId: id, descripcion: p.descripcion, precioUnitario: precio, tasaIva: p.tasaIva } : { productoId: '' });
  };
  const t = totales(lineas, mon);
  const cambiarMoneda = (m: Moneda) => {
    if (m === mon) return;
    setMon(m);
    // Los precios cargados quedan en la moneda anterior: se convierten si hay tipo de cambio
    if (tc > 0)
      setLineas(lineas.map((l) => {
        const conv = (n: number) => (m === 'USD' ? redondear(n / tc, 'USD') : redondear(n * tc, 'PYG'));
        return { ...l, precioUnitario: conv(l.precioUnitario), descuentoUnitario: conv(l.descuentoUnitario) };
      }));
  };

  // Plazo y vencimiento se mantienen sincronizados: al cambiar uno se recalcula el otro
  const cambiarPlazo = (v: string) => {
    setPlazo(v);
    const n = Number(v);
    if (v && Number.isInteger(n) && n >= 1 && n <= PLAZO_MAX) setVenc(sumarDias(hoyPy(), n));
  };
  const cambiarVenc = (v: string) => {
    setVenc(v);
    const n = v ? diasHasta(v) : NaN;
    setPlazo(Number.isInteger(n) && n >= 1 ? String(n) : '');
  };
  const cliente = clientes.datos?.find((c) => c.id === clienteId);
  const caja = activos.find((x) => x.id === timbradoId) ?? activos[0];

  /** Valida y muestra el resumen; la emisión se confirma desde ahí. */
  const revisar = () => {
    setError('');
    if (lineas.some((l) => !l.descripcion || l.cantidad <= 0)) return setError('Complete la descripción y la cantidad de cada ítem');
    if (lineas.some((l) => !(l.precioUnitario > 0))) return setError('Cada ítem debe tener un precio mayor a cero');
    if (mon === 'USD' && !(tc > 0)) return setError('Indique el tipo de cambio (guaraníes por dólar)');
    if (condicion === 2) {
      const e = errorCredito(plazo, venc);
      if (e) return setError(e);
    }
    setResumen(true);
  };

  const emitir = async () => {
    setResumen(false);
    if (mon === 'USD')
      try {
        localStorage.setItem(TC_GUARDADO, tipoCambio);
      } catch {
        /* sin almacenamiento: no se recuerda */
      }
    setEnviando(true);
    try {
      await api('/documentos', {
        body: {
          timbradoId: timbradoId || undefined,
          clienteId: clienteId || undefined,
          condicion,
          // Solo a crédito: al contado no se envían plazo ni vencimiento aunque hayan quedado cargados
          ...(condicion === 2 ? { plazoDias: Number(plazo), vencimiento: venc } : {}),
          tipoTransaccion,
          moneda: mon,
          tipoCambio: mon === 'USD' ? tc : undefined,
          enviar,
          items: lineas.map((l) => ({
            productoId: l.productoId || undefined,
            descripcion: l.descripcion,
            cantidad: l.cantidad,
            precioUnitario: l.precioUnitario,
            descuentoUnitario: l.descuentoUnitario || undefined,
            tasaIva: l.tasaIva,
          })),
        },
      });
      nav('/documentos');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="stack">
      <div className="page-head"><h1>Nueva factura electrónica</h1></div>
      <Alerta>{error}</Alerta>
      {timbrados.datos && !activos.length && <Alerta tipo="info">Primero cargue un timbrado activo en Administración → Timbrados.</Alerta>}

      <div className="card">
        <div className="form-grid">
          <label className="f">
            Timbrado / punto de expedición
            <select value={timbradoId} onChange={(e) => setTimbradoId(e.target.value)}>
              {activos.map((t) => (
                <option key={t.id} value={t.id}>{t.numero} · {t.establecimiento}-{t.puntoExpedicion} (próx. {t.ultimoNumero + 1})</option>
              ))}
            </select>
          </label>
          <label className="f">
            Cliente
            <select value={clienteId} onChange={(e) => setClienteId(e.target.value)}>
              <option value="">Consumidor final (sin nombre)</option>
              {clientes.datos?.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.razonSocial} — {c.contribuyente ? `RUC ${c.ruc}-${c.dv}` : `Doc. ${c.numeroDocumento ?? ''}`}
                </option>
              ))}
            </select>
          </label>
          <label className="f">
            Condición
            <select value={condicion} onChange={(e) => setCondicion(Number(e.target.value) as 1 | 2)}>
              <option value={1}>Contado</option>
              <option value={2}>Crédito</option>
            </select>
          </label>
          {condicion === 2 && (
            <>
              <label className="f">
                Plazo del crédito <span className="h">días desde hoy</span>
                <input type="number" min="1" max={PLAZO_MAX} step="1" value={plazo} onChange={(e) => cambiarPlazo(e.target.value)} />
                <span className="plazos-rapidos">
                  {PLAZOS_RAPIDOS.map((n) => (
                    <button key={n} type="button" className={`btn btn-sm ${plazo === String(n) ? 'btn-primary' : 'btn-ghost'}`} onClick={() => cambiarPlazo(String(n))}>{n} días</button>
                  ))}
                </span>
              </label>
              <label className="f">
                Fecha de vencimiento
                <input type="date" min={sumarDias(hoyPy(), 1)} value={venc} onChange={(e) => cambiarVenc(e.target.value)} />
              </label>
            </>
          )}
          <label className="f">
            Tipo de transacción
            <select value={tipoTransaccion} onChange={(e) => setTipoTransaccion(Number(e.target.value))}>
              <option value={1}>Venta de mercadería</option>
              <option value={2}>Prestación de servicios</option>
              <option value={3}>Mixto</option>
            </select>
          </label>
          <label className="f">
            Moneda
            <select value={mon} onChange={(e) => cambiarMoneda(e.target.value as Moneda)}>
              <option value="PYG">Guaraníes (Gs.)</option>
              <option value="USD">Dólares (US$)</option>
            </select>
          </label>
          {mon === 'USD' && (
            <label className="f">
              Tipo de cambio <span className="h">Gs. por US$ 1</span>
              <input type="number" min="0" step="any" value={tipoCambio} placeholder="ej: 7300" onChange={(e) => setTipoCambio(e.target.value)} />
            </label>
          )}
        </div>
      </div>

      <div className="card">
        <h2>Ítems</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr><th style={{ width: 190 }}>Producto</th><th>Descripción</th><th style={{ width: 90 }}>Cant.</th><th style={{ width: 130 }}>Precio {mon === 'USD' ? 'US$' : 'Gs.'} (IVA incl.)</th><th style={{ width: 110 }}>Desc. unit.</th><th style={{ width: 95 }}>IVA</th><th className="num">Subtotal</th><th></th></tr>
            </thead>
            <tbody>
              {lineas.map((l, i) => (
                <tr key={i}>
                  <td>
                    <select value={l.productoId} onChange={(e) => elegirProducto(i, e.target.value)} aria-label="Producto">
                      <option value="">Ítem libre</option>
                      {productos.datos?.filter((p) => p.activo).map((p) => <option key={p.id} value={p.id}>{p.codigo}</option>)}
                    </select>
                  </td>
                  <td><input value={l.descripcion} onChange={(e) => cambiar(i, { descripcion: e.target.value })} aria-label="Descripción" /></td>
                  <td><input type="number" min="0" step="any" value={l.cantidad} onChange={(e) => cambiar(i, { cantidad: Number(e.target.value) })} aria-label="Cantidad" /></td>
                  <td><input type="number" min="0" step={mon === 'USD' ? '0.01' : '1'} value={l.precioUnitario} onChange={(e) => cambiar(i, { precioUnitario: Number(e.target.value) })} aria-label="Precio" /></td>
                  <td><input type="number" min="0" step={mon === 'USD' ? '0.01' : '1'} value={l.descuentoUnitario} onChange={(e) => cambiar(i, { descuentoUnitario: Number(e.target.value) })} aria-label="Descuento" /></td>
                  <td>
                    <select value={l.tasaIva} disabled={!!l.productoId} onChange={(e) => cambiar(i, { tasaIva: Number(e.target.value) as 0 | 5 | 10 })} aria-label="IVA">
                      <option value={10}>10%</option><option value={5}>5%</option><option value={0}>Exento</option>
                    </select>
                  </td>
                  <td className="num">{moneda(subtotal(l, mon), mon)}</td>
                  <td>
                    <button className="btn btn-sm btn-ghost" disabled={lineas.length === 1} onClick={() => setLineas(lineas.filter((_, j) => j !== i))} aria-label="Quitar ítem">✕</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button className="btn btn-sm" style={{ marginTop: 12 }} onClick={() => setLineas([...lineas, lineaVacia()])}>+ Agregar ítem</button>

        <div className="totales" style={{ marginTop: 18 }}>
          <div className="muted">IVA 5%: {moneda(t.iva5, mon)} · IVA 10%: {moneda(t.iva10, mon)}</div>
          <div className="tg">Total: {moneda(t.total, mon)}</div>
          {mon === 'USD' && tc > 0 && <div className="muted">Equivale a {moneda(Math.round(t.total * tc))} (tipo de cambio {tc.toLocaleString('es-PY')})</div>}
        </div>
      </div>

      <div className="page-head">
        <label className="check"><input type="checkbox" checked={enviar} onChange={(e) => setEnviar(e.target.checked)} /> Enviar a SIFEN al emitir</label>
        <button className="btn btn-primary" disabled={enviando || !activos.length} onClick={revisar}>
          {enviando ? 'Emitiendo…' : 'Emitir factura'}
        </button>
      </div>

      {resumen && (
        <Modal titulo="Revisar antes de emitir" onCerrar={() => setResumen(false)}>
          <table className="resumen-emision">
            <tbody>
              <tr><th>Caja</th><td>{caja ? `${caja.establecimiento}-${caja.puntoExpedicion} · Timbrado ${caja.numero}` : '—'}</td></tr>
              <tr><th>Cliente</th><td>{cliente ? `${cliente.razonSocial} — ${cliente.contribuyente ? `RUC ${cliente.ruc}-${cliente.dv}` : `Doc. ${cliente.numeroDocumento ?? ''}`}` : 'Consumidor final (sin nombre)'}</td></tr>
              <tr><th>Condición de venta</th><td><strong>{condicion === 1 ? 'Contado' : 'Crédito'}</strong></td></tr>
              {condicion === 2 ? (
                <>
                  <tr><th>Plazo</th><td>{plazo} días</td></tr>
                  <tr><th>Vencimiento</th><td>{fechaLegible(venc)}</td></tr>
                </>
              ) : (
                <tr><th>Forma de pago</th><td>Efectivo</td></tr>
              )}
              <tr><th>Moneda</th><td>{mon === 'USD' ? `Dólares · tipo de cambio ${tc.toLocaleString('es-PY')}` : 'Guaraníes'}</td></tr>
              <tr><th>Total</th><td><strong>{moneda(t.total, mon)}</strong>{mon === 'USD' && tc > 0 ? ` (${moneda(Math.round(t.total * tc))})` : ''} · {lineas.length} ítem{lineas.length === 1 ? '' : 's'}</td></tr>
              <tr><th>Envío</th><td>{enviar ? 'Se envía a SIFEN al emitir' : 'Se guarda sin enviar a SIFEN'}</td></tr>
            </tbody>
          </table>
          <div className="resumen-sifen">
            <div className="lbl">Condición de venta en el XML de SIFEN</div>
            {condicion === 2 ? (
              <code>iCondOpe 2 (Crédito) · iCondCred 1 (Plazo) · dPlazoCre "{plazo} días"</code>
            ) : (
              <code>iCondOpe 1 (Contado) · iTiPago 1 (Efectivo) · dMonTiPag {t.total.toLocaleString('es-PY')}</code>
            )}
            {condicion === 2 && (
              <p className="muted">El XML de SIFEN no tiene un campo de vencimiento para el crédito a plazo: la fecha se guarda en el documento y se imprime en el KuDE.</p>
            )}
          </div>
          <div className="modal-pie">
            <button className="btn" onClick={() => setResumen(false)}>Volver y corregir</button>
            <button className="btn btn-primary" onClick={emitir}>Confirmar y emitir</button>
          </div>
        </Modal>
      )}
    </div>
  );
}
