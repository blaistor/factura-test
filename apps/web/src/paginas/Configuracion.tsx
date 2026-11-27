import { useEffect, useState } from 'react';
import { api } from '../api';
import { Alerta, Cargando, useDatos } from '../componentes';
import { soloFecha } from '../formato';
import { useSesion } from '../sesion';
import type { Empresa } from '../tipos';
import { FormEmpresa, normalizarEmpresa, type DatosEmpresa } from './FormEmpresa';
import { ConfigCorreo } from './ConfigCorreo';
import { ExportarXml } from './ExportarXml';

function aBase64(f: File): Promise<string> {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(String(r.result).split(',')[1] ?? '');
    r.onerror = () => rej(new Error('No se pudo leer el archivo'));
    r.readAsDataURL(f);
  });
}

export function Configuracion() {
  const esSuper = useSesion().usuario?.rol === 'superadmin';
  const { datos: empresa, error, recargar } = useDatos<Empresa>('/empresa');
  const [form, setForm] = useState<DatosEmpresa>({});
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'err'; txt: string } | null>(null);
  const [archivo, setArchivo] = useState<File | null>(null);
  const [certPass, setCertPass] = useState('');
  const [csc, setCsc] = useState({ idCsc: '0001', csc: '' });
  const [apiKey, setApiKey] = useState('');

  useEffect(() => {
    if (empresa) {
      setForm(empresa as unknown as DatosEmpresa);
      setCsc((c) => ({ ...c, idCsc: empresa.idCsc }));
    }
  }, [empresa]);

  const ejecutar = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ tipo: 'ok', txt: ok });
      recargar();
    } catch (e) {
      setMsg({ tipo: 'err', txt: (e as Error).message });
    }
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  if (!empresa) return error ? <Alerta>{error}</Alerta> : <Cargando />;
  const vence = empresa.certificadoVence ? new Date(empresa.certificadoVence) : null;
  const diasVence = vence ? Math.floor((vence.getTime() - Date.now()) / 86_400_000) : null;

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Configuración</h1>
        <span className={`amb ${empresa.ambiente}`}>{empresa.ambiente === 'prod' ? 'Producción' : 'Ambiente de pruebas'}</span>
      </div>
      {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}

      <div className="card">
        <h2>Ambiente SIFEN</h2>
        <label className="check">
          <input
            type="checkbox"
            checked={empresa.soloPruebas}
            disabled={!esSuper}
            onChange={(e) => {
              const activar = e.target.checked;
              if (!activar && !confirm('Al quitar el bloqueo, esta empresa podrá pasar a PRODUCCIÓN y emitir facturas con validez fiscal. ¿Continuar?')) return;
              ejecutar(
                () => api(`/empresas/${empresa.id}/solo-pruebas`, { method: 'PATCH', body: { soloPruebas: activar } }),
                activar ? 'Bloqueada en ambiente de pruebas' : 'Bloqueo quitado: ahora puede elegir Producción en los datos del emisor',
              );
            }}
          />
          Solo ambiente de pruebas
        </label>
        <p className="muted" style={{ margin: '8px 0 0' }}>
          {empresa.soloPruebas
            ? 'Bloqueado: los documentos se envían solo a sifen-test y no tienen validez fiscal. No se puede pasar a producción.'
            : 'Sin bloqueo: puede elegir el ambiente de Producción en los datos del emisor.'}
          {!esSuper && ' Solo el superadmin puede cambiar esta opción.'}
        </p>
      </div>

      <div className="card">
        <h2>Datos del emisor</h2>
        <FormEmpresa datos={form} onChange={setForm} />
        <div className="modal-pie">
          <button className="btn btn-primary" onClick={() => ejecutar(() => api('/empresa', { method: 'PUT', body: normalizarEmpresa(form) }), 'Datos guardados')}>
            Guardar datos
          </button>
        </div>
      </div>

      <div className="grid-2">
        <div className="card">
          <h2>Certificado digital (.p12 / .pfx)</h2>
          {empresa.tieneCertificado ? (
            <p>
              <strong>{empresa.certificadoTitular}</strong>
              <br />
              <span className={diasVence !== null && diasVence < 30 ? 'badge b-warn' : 'muted'}>
                Vence el {vence && soloFecha(vence.toISOString())} {diasVence !== null && `(${diasVence} días)`}
              </span>
            </p>
          ) : (
            <Alerta tipo="info">Sin certificado: no se pueden firmar documentos.</Alerta>
          )}
          <div className="stack" style={{ gap: 10 }}>
            <input type="file" accept=".p12,.pfx" onChange={(e) => setArchivo(e.target.files?.[0] ?? null)} aria-label="Archivo de certificado" />
            <input type="password" placeholder="Contraseña del certificado" value={certPass} onChange={(e) => setCertPass(e.target.value)} />
            <button
              className="btn btn-primary"
              disabled={!archivo || !certPass}
              onClick={() =>
                ejecutar(async () => {
                  await api('/empresa/certificado', { method: 'PUT', body: { archivoBase64: await aBase64(archivo!), password: certPass } });
                  setCertPass('');
                }, 'Certificado cargado')
              }
            >
              Cargar certificado
            </button>
          </div>
        </div>

        <div className="card">
          <h2>Código de Seguridad del Contribuyente (CSC)</h2>
          <p className="muted">Lo entrega la DNIT por Marangatu. Se usa para el código QR. {empresa.tieneCsc && '✓ Configurado.'}</p>
          <div className="stack" style={{ gap: 10 }}>
            <input placeholder="ID CSC (ej: 0001)" value={csc.idCsc} onChange={(e) => setCsc({ ...csc, idCsc: e.target.value })} />
            <input type="password" placeholder="CSC" value={csc.csc} onChange={(e) => setCsc({ ...csc, csc: e.target.value })} />
            <button className="btn btn-primary" disabled={!csc.csc} onClick={() => ejecutar(async () => { await api('/empresa/csc', { method: 'PUT', body: csc }); setCsc({ ...csc, csc: '' }); }, 'CSC guardado')}>
              Guardar CSC
            </button>
          </div>
        </div>
      </div>

      <ConfigCorreo />
      <ExportarXml />

      <div className="card">
        <h2>Integración por API</h2>
        <p className="muted">
          Use la API key en el encabezado <span className="mono">X-API-Key</span> para emitir desde su sistema:{' '}
          <span className="mono">POST /api/documentos</span>.
          {empresa.tieneApiKey && <> Clave actual: <span className="mono">{empresa.apiKeyPrefijo}…</span></>}
        </p>
        {apiKey && (
          <Alerta tipo="ok">
            Copie esta clave ahora, no se volverá a mostrar: <span className="mono" style={{ userSelect: 'all' }}>{apiKey}</span>
          </Alerta>
        )}
        <button
          className="btn"
          onClick={() => {
            if (empresa.tieneApiKey && !confirm('La clave anterior dejará de funcionar. ¿Continuar?')) return;
            ejecutar(async () => setApiKey((await api<{ apiKey: string }>('/empresa/api-key', { method: 'POST' })).apiKey), 'API key generada');
          }}
        >
          {empresa.tieneApiKey ? 'Regenerar API key' : 'Generar API key'}
        </button>
      </div>
    </div>
  );
}
