import type { ActividadEconomica, Empresa } from '../tipos';

type Campo = Exclude<keyof Empresa, 'actividades'>;
export type DatosEmpresa = Partial<Record<Campo, string | number | boolean | null>> & { actividades?: ActividadEconomica[] };

/** SIFEN admite hasta 9 actividades económicas por emisor (gActEco). */
const MAX_ACTIVIDADES = 9;

const CAMPOS: [Campo, string, string?][] = [
  ['ruc', 'RUC', 'sin DV'],
  ['razonSocial', 'Razón social'],
  ['nombreFantasia', 'Nombre de fantasía'],
  ['direccion', 'Dirección'],
  ['numeroCasa', 'Número de casa'],
  ['departamentoCodigo', 'Código departamento', 'tabla SIFEN'],
  ['departamentoDesc', 'Departamento'],
  ['ciudadCodigo', 'Código ciudad', 'tabla SIFEN'],
  ['ciudadDesc', 'Ciudad'],
  ['telefono', 'Teléfono'],
  ['email', 'Correo'],
];

export const EMPRESA_NUEVA: DatosEmpresa = {
  tipoContribuyente: 2, numeroCasa: '0', departamentoCodigo: 1, departamentoDesc: 'CAPITAL',
  ciudadCodigo: 1, ciudadDesc: 'ASUNCION (DISTRITO)', ambiente: 'test', idCsc: '0001', soloPruebas: true,
  actividades: [{ codigo: '', descripcion: '' }],
};

/** Lista de actividades a editar: la guardada o, en datos antiguos, la principal sola. */
function actividadesDe(d: DatosEmpresa): ActividadEconomica[] {
  if (d.actividades?.length) return d.actividades;
  return [{ codigo: String(d.actividadCodigo ?? ''), descripcion: String(d.actividadDesc ?? '') }];
}

/** Convierte los campos numéricos antes de enviar. */
export function normalizarEmpresa(d: DatosEmpresa) {
  const out: Record<string, unknown> = {};
  for (const [k] of CAMPOS) out[k] = d[k] ?? '';
  out.nombreFantasia = d.nombreFantasia || null;
  out.tipoContribuyente = Number(d.tipoContribuyente);
  out.tipoImpuesto = Number(d.tipoImpuesto ?? 1);
  out.departamentoCodigo = Number(d.departamentoCodigo);
  out.ciudadCodigo = Number(d.ciudadCodigo);
  out.ambiente = d.soloPruebas !== false ? 'test' : d.ambiente;
  out.idCsc = d.idCsc;
  out.actividades = actividadesDe(d)
    .map((a) => ({ codigo: a.codigo.trim(), descripcion: a.descripcion.trim() }))
    .filter((a) => a.codigo || a.descripcion);
  return out;
}

/** Actividades económicas del emisor (la primera es la principal). */
function Actividades({ datos, onChange }: { datos: DatosEmpresa; onChange: (d: DatosEmpresa) => void }) {
  const lista = actividadesDe(datos);
  const poner = (l: ActividadEconomica[]) => onChange({ ...datos, actividades: l });
  const cambiar = (i: number, c: Partial<ActividadEconomica>) => poner(lista.map((a, j) => (j === i ? { ...a, ...c } : a)));
  const mover = (i: number, d: -1 | 1) => {
    const l = [...lista];
    [l[i], l[i + d]] = [l[i + d], l[i]];
    poner(l);
  };
  const codigos = lista.map((a) => a.codigo.trim()).filter(Boolean);
  const repetido = (c: string) => !!c.trim() && codigos.filter((x) => x === c.trim()).length > 1;
  return (
    <div className="actividades">
      <div className="actividades-cab">
        <strong>Actividades económicas</strong>
        <span className="muted">
          Según su RUC (máximo {MAX_ACTIVIDADES}). En las facturas y demás documentos va solo la principal (la primera); use ↑ para cambiarla.
        </span>
      </div>
      {lista.map((a, i) => (
        <div key={i} className="actividad-fila">
          <span className={`badge ${i === 0 ? 'b-ok' : 'b-mute'}`}>{i === 0 ? 'Principal' : `Secundaria ${i}`}</span>
          <input
            aria-label={`Código actividad ${i + 1}`}
            placeholder="Código"
            inputMode="numeric"
            maxLength={8}
            value={a.codigo}
            onChange={(e) => cambiar(i, { codigo: e.target.value.replace(/\D/g, '') })}
            style={repetido(a.codigo) ? { borderColor: 'var(--danger)' } : undefined}
          />
          <input
            aria-label={`Descripción actividad ${i + 1}`}
            placeholder="Descripción (ej: VENTA AL POR MENOR DE …)"
            maxLength={300}
            value={a.descripcion}
            onChange={(e) => cambiar(i, { descripcion: e.target.value })}
          />
          <div className="actividad-acc">
            <button type="button" className="btn btn-sm" disabled={i === 0} onClick={() => mover(i, -1)} title="Subir (la primera es la principal)" aria-label="Subir">↑</button>
            <button type="button" className="btn btn-sm" disabled={i === lista.length - 1} onClick={() => mover(i, 1)} title="Bajar" aria-label="Bajar">↓</button>
            <button type="button" className="btn btn-sm" disabled={lista.length === 1} onClick={() => poner(lista.filter((_, j) => j !== i))} title="Quitar" aria-label="Quitar">✕</button>
          </div>
        </div>
      ))}
      {codigos.length !== new Set(codigos).size && <div className="muted" style={{ color: 'var(--danger)' }}>Hay códigos de actividad repetidos.</div>}
      <div>
        <button type="button" className="btn btn-sm" disabled={lista.length >= MAX_ACTIVIDADES} onClick={() => poner([...lista, { codigo: '', descripcion: '' }])}>
          + Agregar actividad
        </button>
      </div>
    </div>
  );
}

export function FormEmpresa({ datos, onChange }: { datos: DatosEmpresa; onChange: (d: DatosEmpresa) => void }) {
  return (
    <div className="stack" style={{ gap: 18 }}>
    <div className="form-grid">
      {CAMPOS.map(([k, label, ayuda]) => (
        <label key={k} className="f">
          {label} {ayuda && <span className="h">{ayuda}</span>}
          <input value={String(datos[k] ?? '')} onChange={(e) => onChange({ ...datos, [k]: e.target.value })} />
        </label>
      ))}
      <label className="f">
        Tipo de contribuyente
        <select value={String(datos.tipoContribuyente ?? 2)} onChange={(e) => onChange({ ...datos, tipoContribuyente: Number(e.target.value) })}>
          <option value="1">Persona física</option>
          <option value="2">Persona jurídica</option>
        </select>
      </label>
      <label className="f">
        Tipo de impuesto <span className="h">en todas las facturas</span>
        <select value={String(datos.tipoImpuesto ?? 1)} onChange={(e) => onChange({ ...datos, tipoImpuesto: Number(e.target.value) })}>
          <option value="1">IVA</option>
          <option value="5">IVA - Renta</option>
        </select>
      </label>
      <label className="f">
        Ambiente SIFEN {datos.soloPruebas !== false && <span className="h">bloqueado en pruebas</span>}
        <select
          value={String(datos.ambiente ?? 'test')}
          disabled={datos.soloPruebas !== false}
          onChange={(e) => onChange({ ...datos, ambiente: e.target.value })}
        >
          <option value="test">Pruebas (sifen-test)</option>
          <option value="prod">Producción</option>
        </select>
      </label>
    </div>
    <Actividades datos={datos} onChange={onChange} />
    </div>
  );
}
