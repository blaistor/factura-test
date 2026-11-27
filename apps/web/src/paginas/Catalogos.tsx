import { useState, type ReactNode } from 'react';
import { api } from '../api';
import { Alerta, Modal, useDatos } from '../componentes';
import { moneda } from '../formato';
import type { Cliente, Producto } from '../tipos';

type Valor = string | number | boolean | null | undefined;
type Registro = { id: string } & Record<string, Valor>;

interface Campo {
  k: string;
  label: string;
  tipo?: 'text' | 'number' | 'date' | 'email' | 'check' | 'select';
  opciones?: [Valor, string][];
  ayuda?: string;
  mostrar?: (v: Record<string, Valor>) => boolean;
}

interface Columna {
  t: string;
  v: (r: Registro) => ReactNode;
  num?: boolean;
}

/** Página CRUD genérica: tabla + modal de alta/edición. */
function Crud({ titulo, ruta, campos, columnas, nuevo }: { titulo: string; ruta: string; campos: Campo[]; columnas: Columna[]; nuevo: Record<string, Valor> }) {
  const [q, setQ] = useState('');
  const { datos, error, recargar } = useDatos<Registro[]>(`${ruta}${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  const [edit, setEdit] = useState<Record<string, Valor> | null>(null);
  const [err, setErr] = useState('');

  const guardar = async () => {
    setErr('');
    const body: Record<string, Valor> = {};
    for (const c of campos) {
      if (c.mostrar && !c.mostrar(edit!)) continue;
      let v = edit![c.k];
      if (c.tipo === 'number' || (c.tipo === 'select' && typeof c.opciones?.[0]?.[0] === 'number')) v = v === '' || v == null ? null : Number(v);
      if (c.tipo === 'date' && typeof v === 'string') v = v.slice(0, 10);
      body[c.k] = v === '' ? null : v;
    }
    try {
      if (edit!.id) await api(`${ruta}/${edit!.id}`, { method: 'PUT', body });
      else await api(ruta, { body });
      setEdit(null);
      recargar();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const borrar = async (r: Registro) => {
    if (!confirm('¿Eliminar este registro?')) return;
    try {
      await api(`${ruta}/${r.id}`, { method: 'DELETE' });
      recargar();
    } catch (e) {
      alert((e as Error).message);
    }
  };

  return (
    <div>
      <div className="page-head">
        <h1>{titulo}</h1>
        <button className="btn btn-primary" onClick={() => { setErr(''); setEdit({ ...nuevo }); }}>+ Nuevo</button>
      </div>
      <div className="filtros"><input placeholder="Buscar…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <Alerta>{error}</Alerta>
      <div className="table-wrap">
        <table>
          <thead><tr>{columnas.map((c) => <th key={c.t} className={c.num ? 'num' : ''}>{c.t}</th>)}<th></th></tr></thead>
          <tbody>
            {datos?.map((r) => (
              <tr key={r.id}>
                {columnas.map((c) => <td key={c.t} className={c.num ? 'num' : ''}>{c.v(r)}</td>)}
                <td>
                  <div className="acciones">
                    <button className="btn btn-sm" onClick={() => { setErr(''); setEdit({ ...r }); }}>Editar</button>
                    <button className="btn btn-sm btn-danger" onClick={() => borrar(r)}>Eliminar</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {datos && !datos.length && <div className="vacio">Sin registros.</div>}
      </div>

      {edit && (
        <Modal titulo={edit.id ? `Editar ${titulo.toLowerCase()}` : `Nuevo ${titulo.toLowerCase().replace(/s$/, '')}`} onCerrar={() => setEdit(null)}>
          <Alerta>{err}</Alerta>
          <div className="form-grid">
            {campos.filter((c) => !c.mostrar || c.mostrar(edit)).map((c) => {
              const v = edit[c.k];
              if (c.tipo === 'check')
                return (
                  <label key={c.k} className="check">
                    <input type="checkbox" checked={!!v} onChange={(e) => setEdit({ ...edit, [c.k]: e.target.checked })} /> {c.label}
                  </label>
                );
              return (
                <label key={c.k} className="f">
                  {c.label} {c.ayuda && <span className="h">{c.ayuda}</span>}
                  {c.tipo === 'select' ? (
                    <select value={String(v ?? '')} onChange={(e) => setEdit({ ...edit, [c.k]: e.target.value })}>
                      {c.opciones!.map(([ov, ot]) => <option key={String(ov)} value={String(ov ?? '')}>{ot}</option>)}
                    </select>
                  ) : (
                    <input
                      type={c.tipo ?? 'text'}
                      value={c.tipo === 'date' && typeof v === 'string' ? v.slice(0, 10) : String(v ?? '')}
                      onChange={(e) => setEdit({ ...edit, [c.k]: e.target.value })}
                    />
                  )}
                </label>
              );
            })}
          </div>
          <div className="modal-pie">
            <button className="btn" onClick={() => setEdit(null)}>Cancelar</button>
            <button className="btn btn-primary" onClick={guardar}>Guardar</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/** Tipo de operación del receptor (iTiOpe de SIFEN) con su descripción. */
const TIPOS_OPERACION: Record<number, string> = {
  1: 'B2B - Empresa a empresa',
  2: 'B2C - Empresa a consumidor final',
  3: 'B2G - Empresa a gobierno (Estado)',
  4: 'B2F - Empresa a extranjero (exportación)',
};

/** Países (código ISO alfa-3 de la tabla de SIFEN). */
const PAISES: Record<string, string> = {
  PRY: 'Paraguay', ARG: 'Argentina', BRA: 'Brasil', BOL: 'Bolivia', URY: 'Uruguay', CHL: 'Chile', PER: 'Perú',
  USA: 'Estados Unidos', ESP: 'España', CHN: 'China', DEU: 'Alemania', ITA: 'Italia', JPN: 'Japón', KOR: 'Corea del Sur',
};

const esContrib = (v: Record<string, Valor>) => !!v.contribuyente;
const noContrib = (v: Record<string, Valor>) => !v.contribuyente;

export function Clientes() {
  return (
    <Crud
      titulo="Clientes"
      ruta="/clientes"
      nuevo={{ contribuyente: true, tipoContribuyente: 2, tipoOperacion: 1, tipoDocIdentidad: 1, pais: 'PRY' }}
      campos={[
        { k: 'contribuyente', label: 'Es contribuyente en Paraguay (tiene RUC)', tipo: 'check', ayuda: 'extranjeros sin RUC: desmarcar' },
        { k: 'razonSocial', label: 'Nombre o razón social' },
        { k: 'ruc', label: 'RUC', ayuda: 'sin DV, solo números', mostrar: esContrib },
        { k: 'dv', label: 'DV', tipo: 'number', ayuda: 'vacío = se calcula', mostrar: esContrib },
        { k: 'tipoContribuyente', label: 'Tipo', tipo: 'select', opciones: [[1, 'Persona física'], [2, 'Persona jurídica']], mostrar: esContrib },
        { k: 'tipoDocIdentidad', label: 'Tipo de documento', tipo: 'select', opciones: [[1, 'Cédula paraguaya'], [2, 'Pasaporte'], [3, 'Cédula extranjera'], [4, 'Carnet de residencia'], [9, 'Otro']], mostrar: noContrib },
        { k: 'numeroDocumento', label: 'Número de documento', ayuda: 'tal cual figura, sin DV', mostrar: noContrib },
        { k: 'pais', label: 'País', tipo: 'select', opciones: Object.entries(PAISES), mostrar: noContrib },
        { k: 'tipoOperacion', label: 'Tipo de operación', tipo: 'select', opciones: Object.entries(TIPOS_OPERACION).map(([k, v]) => [Number(k), v]) },
        { k: 'email', label: 'Correo', tipo: 'email' },
        { k: 'telefono', label: 'Teléfono' },
        { k: 'direccion', label: 'Dirección' },
      ]}
      columnas={[
        { t: 'Nombre', v: (r) => r.razonSocial as string },
        { t: 'Documento', v: (r) => (r.contribuyente ? `RUC ${r.ruc}-${r.dv}` : `Doc. ${r.numeroDocumento ?? '—'}${r.pais && r.pais !== 'PRY' ? ` · ${PAISES[r.pais as string] ?? r.pais}` : ''}`) },
        { t: 'Operación', v: (r) => <span title={TIPOS_OPERACION[r.tipoOperacion as number]}>{TIPOS_OPERACION[r.tipoOperacion as number]?.slice(0, 3) ?? '—'}</span> },
        { t: 'Correo', v: (r) => (r.email as string) || '—' },
      ]}
    />
  );
}

export function Productos() {
  return (
    <Crud
      titulo="Productos"
      ruta="/productos"
      nuevo={{ unidadMedida: 77, tasaIva: 10, activo: true, precio: 0 }}
      campos={[
        { k: 'codigo', label: 'Código' },
        { k: 'descripcion', label: 'Descripción' },
        { k: 'precio', label: 'Precio unitario', tipo: 'number', ayuda: 'IVA incluido' },
        { k: 'tasaIva', label: 'IVA', tipo: 'select', opciones: [[10, '10%'], [5, '5%'], [0, 'Exento']] },
        { k: 'unidadMedida', label: 'Unidad de medida', tipo: 'number', ayuda: 'código SIFEN (77 = UNI)' },
        { k: 'codigoBarras', label: 'Código de barras', ayuda: 'opcional: va en la factura y en el KuDE' },
        { k: 'activo', label: 'Activo', tipo: 'check' },
      ]}
      columnas={[
        { t: 'Código', v: (r) => <span className="mono">{r.codigo as string}</span> },
        { t: 'Descripción', v: (r) => r.descripcion as string },
        { t: 'IVA', v: (r) => (r.tasaIva ? `${r.tasaIva}%` : 'Exento') },
        { t: 'Precio', v: (r) => moneda(r.precio as number), num: true },
      ]}
    />
  );
}

// Re-exports de tipos para mantener la referencia (documentación)
export type { Cliente, Producto };
