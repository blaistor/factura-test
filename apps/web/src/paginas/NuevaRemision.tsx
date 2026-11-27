import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { Alerta, useDatos } from '../componentes';
import type { Cliente, Empresa, Producto } from '../tipos';

const MOTIVOS: Record<number, string> = {
  1: 'Traslado por ventas', 2: 'Traslado por consignación', 3: 'Exportación', 4: 'Traslado por compra', 5: 'Importación',
  6: 'Traslado por devolución', 7: 'Traslado entre locales de la empresa', 8: 'Traslado de bienes por transformación',
  9: 'Traslado de bienes por reparación', 10: 'Traslado por emisor móvil', 11: 'Exhibición o demostración',
  12: 'Participación en ferias', 13: 'Traslado de encomienda', 14: 'Decomiso', 99: 'Otro',
};
const RESPONSABLES: Record<number, string> = {
  1: 'Emisor de la factura', 2: 'Poseedor de la factura y bienes', 3: 'Empresa transportista', 4: 'Despachante de Aduanas', 5: 'Agente de transporte o intermediario',
};
const FLETE: Record<number, string> = { 1: 'Emisor de la factura', 2: 'Receptor de la factura', 3: 'Tercero', 4: 'Agente intermediario', 5: 'Transporte propio' };
const MODALIDAD: Record<number, string> = { 1: 'Terrestre', 2: 'Fluvial', 3: 'Aéreo', 4: 'Multimodal' };

interface Linea { productoId: string; codigo: string; descripcion: string; cantidad: string }
const hoy = (dias = 0) => new Date(Date.now() + dias * 86_400_000 - 3 * 3_600_000).toISOString().slice(0, 10);

/** Nota de remisión electrónica: traslado de mercadería (sin precios). */
export function NuevaRemision() {
  const nav = useNavigate();
  const [params] = useSearchParams();
  const facturaId = params.get('factura') ?? '';
  const clientes = useDatos<Cliente[]>(facturaId ? null : '/clientes');
  const productos = useDatos<Producto[]>(facturaId ? null : '/productos');
  const empresa = useDatos<Empresa>('/empresa');
  const [factura, setFactura] = useState<{ numeroCompleto: string; receptorNombre: string } | null>(null);
  const [clienteId, setClienteId] = useState('');
  const [lineas, setLineas] = useState<Linea[]>([{ productoId: '', codigo: '', descripcion: '', cantidad: '1' }]);
  const [f, setF] = useState({
    motivo: 1, motivoOtro: '', responsable: 1, km: '', fechaFactura: hoy(1),
    tipoTransporte: 1 as 1 | 2, modalidad: 1, flete: 5, inicio: hoy(), fin: hoy(1),
    entDir: '', entNum: '', entDepCod: '1', entDep: 'CAPITAL', entCiuCod: '1', entCiu: 'ASUNCION (DISTRITO)',
    vehTipo: 'CAMION', vehMarca: '', vehIdTipo: 2 as 1 | 2, vehNumero: '',
    trContrib: true, trNombre: '', trRuc: '', trDoc: '', trDomicilio: '',
    chDoc: '', chNombre: '', chDir: '',
  });
  const [enviar, setEnviar] = useState(true);
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);
  const set = (c: Partial<typeof f>) => setF((x) => ({ ...x, ...c }));

  // Desde una factura: copia destinatario e ítems
  useEffect(() => {
    if (!facturaId) return;
    api<{ numeroCompleto: string; receptorNombre: string; items: { codigo: string; descripcion: string; cantidad: number }[] }>(`/documentos/${facturaId}/acreditable`)
      .then((d) => {
        setFactura(d);
        setLineas(d.items.map((it) => ({ productoId: '', codigo: it.codigo, descripcion: it.descripcion, cantidad: String(it.cantidad) })));
      })
      .catch((e) => setError((e as Error).message));
  }, [facturaId]);

  // Transporte propio: el transportista es la propia empresa
  useEffect(() => {
    const e = empresa.datos;
    if (e && f.tipoTransporte === 1 && !f.trNombre)
      set({ trContrib: true, trNombre: e.razonSocial, trRuc: `${e.ruc}-${e.dv}`, trDomicilio: `${e.direccion} ${e.numeroCasa ?? ''}, ${e.ciudadDesc}`.trim() });
  }, [empresa.datos, f.tipoTransporte]); // eslint-disable-line react-hooks/exhaustive-deps

  const cambiar = (i: number, c: Partial<Linea>) => setLineas(lineas.map((l, j) => (j === i ? { ...l, ...c } : l)));
  const elegirProducto = (i: number, id: string) => {
    const p = productos.datos?.find((x) => x.id === id);
    cambiar(i, p ? { productoId: id, codigo: p.codigo, descripcion: p.descripcion } : { productoId: '' });
  };

  const emitir = async () => {
    setError('');
    if (!facturaId && !clienteId) return setError('Elija el destinatario');
    if (lineas.some((l) => !l.descripcion || !(Number(l.cantidad) > 0))) return setError('Complete la descripción y la cantidad de cada ítem');
    setEnviando(true);
    try {
      const [ruc, dv] = f.trRuc.split('-');
      const r = await api<{ numeroCompleto: string; estado: string; mensajeRespuesta?: string }>('/documentos/remisiones', {
        body: {
          documentoOrigenId: facturaId || undefined,
          clienteId: facturaId ? undefined : clienteId,
          items: lineas.map((l) => ({ productoId: l.productoId || undefined, codigo: l.codigo || undefined, descripcion: l.descripcion, cantidad: Number(l.cantidad) })),
          motivo: f.motivo,
          motivoOtro: f.motivo === 99 ? f.motivoOtro : undefined,
          fechaFuturaFactura: f.motivo === 1 && !facturaId ? f.fechaFactura : undefined,
          responsable: f.responsable,
          kmRecorridos: Number(f.km),
          traslado: {
            tipoTransporte: f.tipoTransporte,
            modalidad: f.modalidad,
            responsableFlete: f.flete,
            fechaInicio: f.inicio,
            fechaFin: f.fin,
            entrega: {
              direccion: f.entDir, numeroCasa: f.entNum || '0',
              departamentoCodigo: Number(f.entDepCod), departamentoDesc: f.entDep,
              ciudadCodigo: Number(f.entCiuCod), ciudadDesc: f.entCiu,
            },
            vehiculo: { tipo: f.vehTipo, marca: f.vehMarca, tipoIdentificacion: f.vehIdTipo, numero: f.vehNumero },
            transportista: {
              contribuyente: f.trContrib,
              nombre: f.trNombre,
              ...(f.trContrib ? { ruc, ...(dv ? { dv: Number(dv) } : {}) } : { tipoDocIdentidad: 1, numeroDocumento: f.trDoc }),
              domicilioFiscal: f.trDomicilio,
              chofer: { documento: f.chDoc, nombre: f.chNombre, direccion: f.chDir },
            },
          },
          enviar,
        },
      });
      nav('/documentos', { state: { aviso: `Nota de remisión ${r.numeroCompleto}: ${r.estado}${r.mensajeRespuesta ? ` — ${r.mensajeRespuesta}` : ''}` } });
    } catch (e) {
      setError((e as Error).message);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setEnviando(false);
    }
  };

  const campo = (label: string, k: keyof typeof f, props: Record<string, unknown> = {}, ayuda?: string) => (
    <label className="f">
      {label} {ayuda && <span className="h">{ayuda}</span>}
      <input value={String(f[k])} onChange={(e) => set({ [k]: e.target.value } as Partial<typeof f>)} {...props} />
    </label>
  );
  const select = (label: string, k: keyof typeof f, opciones: Record<number, string>) => (
    <label className="f">
      {label}
      <select value={String(f[k])} onChange={(e) => set({ [k]: Number(e.target.value) } as Partial<typeof f>)}>
        {Object.entries(opciones).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
      </select>
    </label>
  );

  return (
    <div className="stack">
      <div className="page-head"><h1>Nueva nota de remisión</h1></div>
      {error && <Alerta>{error}</Alerta>}

      <div className="card">
        <h2>Destinatario y motivo</h2>
        <div className="form-grid">
          {facturaId ? (
            <div className="f">Factura asociada<div><strong>{factura?.numeroCompleto ?? '…'}</strong> · {factura?.receptorNombre}</div></div>
          ) : (
            <label className="f">
              Destinatario
              <select value={clienteId} onChange={(e) => setClienteId(e.target.value)}>
                <option value="">— Elija un cliente —</option>
                {clientes.datos?.map((c) => <option key={c.id} value={c.id}>{c.razonSocial} ({c.contribuyente ? `${c.ruc}-${c.dv}` : c.numeroDocumento})</option>)}
              </select>
            </label>
          )}
          {select('Motivo del traslado', 'motivo', MOTIVOS)}
          {f.motivo === 99 && campo('Describa el motivo', 'motivoOtro')}
          {f.motivo === 1 && !facturaId && campo('Fecha prevista de la factura', 'fechaFactura', { type: 'date' }, 'venta aún sin facturar')}
          {select('Responsable de la emisión', 'responsable', RESPONSABLES)}
          {campo('Km estimados del recorrido', 'km', { type: 'number', min: 1 })}
        </div>
      </div>

      <div className="card">
        <h2>Mercadería</h2>
        <div className="table-wrap">
          <table>
            <thead><tr>{!facturaId && <th>Producto</th>}<th>Código</th><th>Descripción</th><th className="num">Cantidad</th><th></th></tr></thead>
            <tbody>
              {lineas.map((l, i) => (
                <tr key={i}>
                  {!facturaId && (
                    <td>
                      <select value={l.productoId} onChange={(e) => elegirProducto(i, e.target.value)}>
                        <option value="">— Libre —</option>
                        {productos.datos?.map((p) => <option key={p.id} value={p.id}>{p.codigo} · {p.descripcion}</option>)}
                      </select>
                    </td>
                  )}
                  <td><input value={l.codigo} style={{ width: 100 }} onChange={(e) => cambiar(i, { codigo: e.target.value })} /></td>
                  <td><input value={l.descripcion} onChange={(e) => cambiar(i, { descripcion: e.target.value })} /></td>
                  <td className="num"><input type="number" min={0} step="any" style={{ width: 90 }} value={l.cantidad} onChange={(e) => cambiar(i, { cantidad: e.target.value })} /></td>
                  <td>{lineas.length > 1 && <button className="btn btn-sm btn-danger" onClick={() => setLineas(lineas.filter((_, j) => j !== i))}>Quitar</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button className="btn btn-sm" style={{ marginTop: 8 }} onClick={() => setLineas([...lineas, { productoId: '', codigo: '', descripcion: '', cantidad: '1' }])}>+ Agregar ítem</button>
      </div>

      <div className="card">
        <h2>Traslado</h2>
        <div className="form-grid">
          <label className="f">
            Tipo de transporte
            <select value={f.tipoTransporte} onChange={(e) => {
              const v = Number(e.target.value) as 1 | 2;
              set(v === 1 ? { tipoTransporte: 1, flete: 5, trNombre: '' } : { tipoTransporte: 2, flete: 1, trContrib: true, trNombre: '', trRuc: '', trDomicilio: '' });
            }}>
              <option value={1}>Propio</option>
              <option value={2}>Tercero (empresa transportista)</option>
            </select>
          </label>
          {select('Modalidad', 'modalidad', MODALIDAD)}
          {select('Flete a cargo de', 'flete', FLETE)}
          {campo('Inicio del traslado', 'inicio', { type: 'date' })}
          {campo('Fin del traslado', 'fin', { type: 'date' })}
        </div>
        <p className="muted" style={{ margin: '12px 0 6px' }}>
          Salida: dirección de la empresa{empresa.datos && ` (${empresa.datos.direccion} - ${empresa.datos.ciudadDesc})`}.
        </p>
        <h2 style={{ marginTop: 12 }}>Lugar de entrega</h2>
        <div className="form-grid">
          {campo('Dirección', 'entDir')}
          {campo('Número', 'entNum')}
          {campo('Código departamento', 'entDepCod', { type: 'number' }, 'tabla SIFEN')}
          {campo('Departamento', 'entDep')}
          {campo('Código ciudad', 'entCiuCod', { type: 'number' }, 'tabla SIFEN')}
          {campo('Ciudad', 'entCiu')}
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Vehículo</h2>
          <div className="form-grid">
            {campo('Tipo de vehículo', 'vehTipo', { maxLength: 10 }, 'ej: CAMION')}
            {campo('Marca', 'vehMarca', { maxLength: 10 })}
            <label className="f">
              Identificación
              <select value={f.vehIdTipo} onChange={(e) => set({ vehIdTipo: Number(e.target.value) as 1 | 2 })}>
                <option value={2}>Matrícula (chapa)</option>
                <option value={1}>N° de identificación</option>
              </select>
            </label>
            {campo('Número', 'vehNumero', {}, 'ej: ABC123')}
          </div>
        </div>
        <div className="card">
          <h2>Transportista y chofer</h2>
          <div className="form-grid">
            {f.tipoTransporte === 2 && (
              <label className="check" style={{ gridColumn: '1 / -1' }}>
                <input type="checkbox" checked={f.trContrib} onChange={(e) => set({ trContrib: e.target.checked })} /> El transportista tiene RUC
              </label>
            )}
            {campo('Transportista', 'trNombre')}
            {f.trContrib ? campo('RUC', 'trRuc', {}, 'con DV, ej: 80000519-8') : campo('Cédula', 'trDoc')}
            {campo('Domicilio fiscal', 'trDomicilio')}
            {campo('Cédula del chofer', 'chDoc')}
            {campo('Nombre del chofer', 'chNombre')}
            {campo('Dirección del chofer', 'chDir')}
          </div>
        </div>
      </div>

      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <label className="check"><input type="checkbox" checked={enviar} onChange={(e) => setEnviar(e.target.checked)} /> Enviar a SIFEN al emitir</label>
        <button className="btn btn-primary" disabled={enviando} onClick={emitir}>{enviando ? 'Emitiendo…' : 'Emitir nota de remisión'}</button>
      </div>
    </div>
  );
}
