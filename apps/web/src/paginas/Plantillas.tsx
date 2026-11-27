import { useEffect, useRef, useState } from 'react';
import { api, apiBlob } from '../api';
import { Alerta, useDatos } from '../componentes';

export interface Plantilla {
  id: string;
  nombre: string;
  tipoDocumento: number;
  formato: 'A4' | 'TICKET';
  fuente: 'Helvetica' | 'Times' | 'Courier';
  colorPrincipal: string;
  textoEncabezado: string | null;
  textoPie: string | null;
  mostrarCodigo: boolean;
  mostrarDescuento: boolean;
  mostrarActividad: boolean;
  porDefecto: boolean;
  tieneLogo: boolean;
  logoBase64?: string;
}

export const TIPOS_DOC: Record<number, string> = {
  1: 'Factura electrónica',
  4: 'Autofactura electrónica',
  5: 'Nota de crédito electrónica',
  6: 'Nota de débito electrónica',
  7: 'Nota de remisión electrónica',
};

type Form = Omit<Plantilla, 'id' | 'tieneLogo' | 'logoBase64'> & {
  id?: string;
  /** undefined = no cambiar, null = quitar, string = nuevo logo */
  logoBase64?: string | null;
  /** para mostrar el logo actual */
  logoVista?: string | null;
};

const NUEVA: Form = {
  nombre: '',
  tipoDocumento: 1,
  formato: 'A4',
  fuente: 'Helvetica',
  colorPrincipal: '#0f766e',
  textoEncabezado: '',
  textoPie: '',
  mostrarCodigo: true,
  mostrarDescuento: true,
  mostrarActividad: true,
  porDefecto: false,
};

const COLORES = ['#0f766e', '#1d4ed8', '#7c3aed', '#be123c', '#c2410c', '#15803d', '#111827'];

function leerArchivo(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result));
    r.onerror = () => rej(new Error('No se pudo leer la imagen'));
    r.readAsDataURL(f);
  });
}

export function Plantillas() {
  const { datos, error, recargar } = useDatos<Plantilla[]>('/plantillas');
  const [form, setForm] = useState<Form | null>(null);
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'err'; txt: string } | null>(null);
  const [vista, setVista] = useState<string | null>(null);
  const [errVista, setErrVista] = useState('');
  const urlAnterior = useRef<string | null>(null);

  // Vista previa en vivo (espera 500 ms desde el último cambio)
  useEffect(() => {
    if (!form) return;
    const t = setTimeout(async () => {
      try {
        setErrVista('');
        const blob = await apiBlob('/plantillas/previsualizar', {
          ...form,
          plantillaId: form.id,
          logoBase64: form.logoBase64,
          textoEncabezado: form.textoEncabezado || null,
          textoPie: form.textoPie || null,
        });
        const url = URL.createObjectURL(blob);
        if (urlAnterior.current) URL.revokeObjectURL(urlAnterior.current);
        urlAnterior.current = url;
        setVista(url);
      } catch (e) {
        setErrVista((e as Error).message);
      }
    }, 500);
    return () => clearTimeout(t);
  }, [form]);

  useEffect(() => () => { if (urlAnterior.current) URL.revokeObjectURL(urlAnterior.current); }, []);

  const abrir = async (p?: Plantilla) => {
    setMsg(null);
    if (!p) return setForm({ ...NUEVA });
    const completa = await api<Plantilla>(`/plantillas/${p.id}`);
    const { tieneLogo, logoBase64, ...resto } = completa;
    void tieneLogo;
    setForm({ ...resto, textoEncabezado: resto.textoEncabezado ?? '', textoPie: resto.textoPie ?? '', logoVista: logoBase64 ?? null });
  };

  const guardar = async () => {
    if (!form) return;
    setMsg(null);
    const { id, logoVista, ...body } = form;
    void logoVista;
    try {
      if (id) await api(`/plantillas/${id}`, { method: 'PUT', body });
      else await api('/plantillas', { body });
      setMsg({ tipo: 'ok', txt: `Plantilla "${form.nombre}" guardada` });
      setForm(null);
      recargar();
    } catch (e) {
      setMsg({ tipo: 'err', txt: (e as Error).message });
    }
  };

  const eliminar = async (p: Plantilla) => {
    if (!confirm(`¿Eliminar la plantilla "${p.nombre}"?`)) return;
    try {
      await api(`/plantillas/${p.id}`, { method: 'DELETE' });
      recargar();
    } catch (e) {
      alert((e as Error).message);
    }
  };

  const hacerDefecto = async (p: Plantilla) => {
    const c = await api<Plantilla>(`/plantillas/${p.id}`);
    const { id, tieneLogo, logoBase64, ...resto } = c;
    void tieneLogo; void logoBase64;
    await api(`/plantillas/${id}`, { method: 'PUT', body: { ...resto, porDefecto: true } });
    recargar();
  };

  const cargarLogo = async (f?: File) => {
    if (!f || !form) return;
    if (f.size > 500 * 1024) return setMsg({ tipo: 'err', txt: 'El logo no puede superar 500 KB' });
    const data = await leerArchivo(f);
    setForm({ ...form, logoBase64: data, logoVista: data });
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => form && setForm({ ...form, [k]: v });

  if (form) {
    return (
      <div>
        <div className="page-head">
          <h1>{form.id ? `Editar plantilla: ${form.nombre}` : 'Nueva plantilla'}</h1>
          <div className="acciones">
            <button className="btn" onClick={() => setForm(null)}>Volver</button>
            <button className="btn btn-primary" disabled={!form.nombre.trim()} onClick={guardar}>Guardar plantilla</button>
          </div>
        </div>
        {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}
        <div className="plantilla-editor">
          <div className="card stack" style={{ gap: 14 }}>
            <label className="f">Nombre de la plantilla<input value={form.nombre} placeholder="Ej: Factura A4 con logo" onChange={(e) => set('nombre', e.target.value)} /></label>
            <label className="f">
              Tipo de documento
              <select value={form.tipoDocumento} onChange={(e) => set('tipoDocumento', Number(e.target.value))}>
                {Object.entries(TIPOS_DOC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
              </select>
            </label>

            <div>
              <div className="lbl-sec">Formato de impresión</div>
              <div className="opciones">
                {(['A4', 'TICKET'] as const).map((f) => (
                  <button key={f} type="button" className={`opcion ${form.formato === f ? 'activa' : ''}`} onClick={() => set('formato', f)}>
                    <strong>{f === 'A4' ? 'Hoja A4' : 'Ticket 80 mm'}</strong>
                    <span>{f === 'A4' ? 'Impresora común' : 'Impresora térmica'}</span>
                  </button>
                ))}
              </div>
            </div>

            <label className="f">
              Fuente
              <select value={form.fuente} onChange={(e) => set('fuente', e.target.value as Form['fuente'])}>
                <option value="Helvetica">Helvetica (moderna)</option>
                <option value="Times">Times (clásica)</option>
                <option value="Courier">Courier (máquina de escribir)</option>
              </select>
            </label>

            <div>
              <div className="lbl-sec">Color principal</div>
              <div className="colores">
                {COLORES.map((c) => (
                  <button key={c} type="button" aria-label={`Color ${c}`} className={`color ${form.colorPrincipal === c ? 'activo' : ''}`} style={{ background: c }} onClick={() => set('colorPrincipal', c)} />
                ))}
                <input type="color" value={form.colorPrincipal} onChange={(e) => set('colorPrincipal', e.target.value)} aria-label="Otro color" />
              </div>
            </div>

            <div>
              <div className="lbl-sec">Logotipo <span className="muted">PNG o JPG, hasta 500 KB</span></div>
              <div className="logo-zona">
                {form.logoVista ? <img src={form.logoVista} alt="Logo" /> : <span className="muted">Sin logo</span>}
                <div className="stack" style={{ gap: 6 }}>
                  <input type="file" accept="image/png,image/jpeg" onChange={(e) => cargarLogo(e.target.files?.[0])} />
                  {form.logoVista && <button type="button" className="btn btn-sm btn-danger" onClick={() => setForm({ ...form, logoBase64: null, logoVista: null })}>Quitar logo</button>}
                </div>
              </div>
            </div>

            <label className="f">Texto adicional en el encabezado <span className="h">opcional, ej: sucursales u horario</span>
              <input value={form.textoEncabezado ?? ''} maxLength={200} onChange={(e) => set('textoEncabezado', e.target.value)} />
            </label>
            <label className="f">Mensaje al pie <span className="h">opcional, ej: ¡Gracias por su compra!</span>
              <input value={form.textoPie ?? ''} maxLength={200} onChange={(e) => set('textoPie', e.target.value)} />
            </label>

            <div>
              <div className="lbl-sec">Mostrar</div>
              <label className="check"><input type="checkbox" checked={form.mostrarActividad} onChange={(e) => set('mostrarActividad', e.target.checked)} /> Actividad económica del emisor</label>
              <label className="check"><input type="checkbox" checked={form.mostrarCodigo} onChange={(e) => set('mostrarCodigo', e.target.checked)} /> Código de producto</label>
              <label className="check"><input type="checkbox" checked={form.mostrarDescuento} onChange={(e) => set('mostrarDescuento', e.target.checked)} /> Columna de descuento</label>
            </div>

            <label className="check"><input type="checkbox" checked={form.porDefecto} onChange={(e) => set('porDefecto', e.target.checked)} /> Usar por defecto para {TIPOS_DOC[form.tipoDocumento].toLowerCase()}</label>
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              Los datos obligatorios del KuDE (RUC, timbrado, CDC, QR, totales e IVA) siempre se incluyen.
            </p>
          </div>

          <div className="card vista-previa">
            <div className="page-head" style={{ marginBottom: 8 }}>
              <h2 style={{ margin: 0 }}>Vista previa</h2>
              <span className="muted" style={{ fontSize: 12 }}>documento de ejemplo con los datos de la empresa</span>
            </div>
            <Alerta>{errVista}</Alerta>
            {vista ? <iframe title="Vista previa del KuDE" src={vista} /> : <div className="vacio">Generando…</div>}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-head">
        <h1>Plantillas de impresión</h1>
        <button className="btn btn-primary" onClick={() => abrir()}>+ Nueva plantilla</button>
      </div>
      <Alerta tipo="info">
        La plantilla define el diseño del PDF (KuDE) de los documentos emitidos. Se usa la marcada <strong>por defecto</strong> de cada tipo de documento,
        también en los PDF que se piden por la API. Si no hay ninguna, se usa el diseño base.
      </Alerta>
      {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}
      <Alerta>{error}</Alerta>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Nombre</th><th>Tipo de documento</th><th>Formato</th><th>Fuente</th><th>Logo</th><th>Por defecto</th><th></th></tr></thead>
          <tbody>
            {datos?.map((p) => (
              <tr key={p.id}>
                <td><span className="color-punto" style={{ background: p.colorPrincipal }} /> {p.nombre}</td>
                <td>{TIPOS_DOC[p.tipoDocumento]}</td>
                <td>{p.formato === 'A4' ? 'A4' : 'Ticket 80 mm'}</td>
                <td>{p.fuente}</td>
                <td>{p.tieneLogo ? 'Sí' : '—'}</td>
                <td>{p.porDefecto ? <span className="badge b-ok">Por defecto</span> : <button className="btn btn-sm btn-ghost" onClick={() => hacerDefecto(p)}>Marcar</button>}</td>
                <td>
                  <div className="acciones">
                    <button className="btn btn-sm" onClick={() => abrir(p)}>Editar</button>
                    <button className="btn btn-sm btn-danger" onClick={() => eliminar(p)}>Eliminar</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {datos && !datos.length && <div className="vacio">Todavía no hay plantillas: los PDF usan el diseño base.</div>}
      </div>
    </div>
  );
}
