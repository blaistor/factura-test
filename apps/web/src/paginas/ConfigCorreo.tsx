import { useEffect, useState } from 'react';
import { api } from '../api';
import { Alerta, useDatos } from '../componentes';

interface Correo {
  host: string;
  puerto: number;
  seguro: boolean;
  usuario: string | null;
  tienePassword: boolean;
  remitente: string;
  remitenteNombre: string | null;
  copiaOculta: string | null;
  envioAutomatico: boolean;
  activo: boolean;
}

const VACIO = { host: '', puerto: '587', seguro: false, usuario: '', password: '', remitente: '', remitenteNombre: '', copiaOculta: '', envioAutomatico: false, activo: true };

/** Servidor de correo (SMTP) de la empresa para enviar el KuDE y el XML a los clientes. */
export function ConfigCorreo() {
  const { datos, recargar } = useDatos<Correo | null>('/empresa/correo');
  const [f, setF] = useState(VACIO);
  const [prueba, setPrueba] = useState('');
  const [msg, setMsg] = useState<{ tipo: 'ok' | 'err'; txt: string } | null>(null);
  const [ocupado, setOcupado] = useState(false);

  useEffect(() => {
    if (datos)
      setF({
        host: datos.host, puerto: String(datos.puerto), seguro: datos.seguro, usuario: datos.usuario ?? '', password: '',
        remitente: datos.remitente, remitenteNombre: datos.remitenteNombre ?? '', copiaOculta: datos.copiaOculta ?? '',
        envioAutomatico: datos.envioAutomatico, activo: datos.activo,
      });
  }, [datos]);

  const correr = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg(null);
    setOcupado(true);
    try {
      await fn();
      setMsg({ tipo: 'ok', txt: ok });
    } catch (e) {
      setMsg({ tipo: 'err', txt: (e as Error).message });
    } finally {
      setOcupado(false);
    }
  };

  const guardar = () =>
    correr(async () => {
      const { password, puerto, ...resto } = f;
      // Contraseña vacía = no cambiar la guardada
      await api('/empresa/correo', { method: 'PUT', body: { ...resto, puerto: Number(puerto), ...(password ? { password } : {}) } });
      setF({ ...f, password: '' });
      recargar();
    }, 'Configuración de correo guardada');

  const set = (k: keyof typeof VACIO) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  return (
    <div className="card">
      <h2>Correo: envío del KuDE a los clientes</h2>
      <p className="muted" style={{ marginTop: 0 }}>
        Servidor de correo (SMTP) de la empresa. Cuando SIFEN aprueba un documento, se envía el KuDE (PDF) y el XML al correo del cliente:
        si la API lo pide con <span className="mono">notificarMail: true</span>, o siempre si activa el envío automático.
        También se puede enviar a mano desde Documentos.
      </p>
      {msg && <Alerta tipo={msg.tipo}>{msg.txt}</Alerta>}
      <div className="form-grid">
        <label className="f">Servidor SMTP <span className="h">ej: smtp.gmail.com</span><input value={f.host} onChange={set('host')} /></label>
        <label className="f">Puerto <span className="h">587 o 465</span><input type="number" value={f.puerto} onChange={(e) => setF({ ...f, puerto: e.target.value, seguro: e.target.value === '465' ? true : f.seguro })} /></label>
        <label className="check" style={{ alignSelf: 'end', paddingBottom: 8 }}><input type="checkbox" checked={f.seguro} onChange={set('seguro')} /> TLS directo (puerto 465)</label>
        <label className="f">Usuario <span className="h">normalmente el correo</span><input value={f.usuario} autoComplete="off" onChange={set('usuario')} /></label>
        <label className="f">
          Contraseña <span className="h">{datos?.tienePassword ? 'guardada; vacío = no cambiar' : 'o contraseña de aplicación'}</span>
          <input type="password" value={f.password} autoComplete="new-password" onChange={set('password')} />
        </label>
        <label className="f">Remitente (De:)<input type="email" value={f.remitente} onChange={set('remitente')} /></label>
        <label className="f">Nombre del remitente <span className="h">opcional</span><input value={f.remitenteNombre} onChange={set('remitenteNombre')} /></label>
        <label className="f">Copia oculta <span className="h">opcional, recibe cada envío</span><input type="email" value={f.copiaOculta} onChange={set('copiaOculta')} /></label>
        <label className="check" style={{ alignSelf: 'end', paddingBottom: 8 }}><input type="checkbox" checked={f.envioAutomatico} onChange={set('envioAutomatico')} /> Envío automático al aprobarse</label>
        <label className="check" style={{ alignSelf: 'end', paddingBottom: 8 }}><input type="checkbox" checked={f.activo} onChange={set('activo')} /> Envío por correo activo</label>
      </div>
      <div className="modal-pie" style={{ flexWrap: 'wrap', gap: 8 }}>
        <input type="email" placeholder="Enviar prueba a…" value={prueba} onChange={(e) => setPrueba(e.target.value)} style={{ maxWidth: 260 }} disabled={!datos} />
        <button className="btn" disabled={!datos || !prueba || ocupado} onClick={() => correr(() => api('/empresa/correo/prueba', { body: { para: prueba } }), `Correo de prueba enviado a ${prueba}`)}>
          Enviar prueba
        </button>
        <button className="btn btn-primary" disabled={!f.host || !f.remitente || ocupado} onClick={guardar}>Guardar correo</button>
      </div>
    </div>
  );
}
