import { useState, type FormEvent } from 'react';
import { useSesion } from '../sesion';
import { Alerta, Logo } from '../componentes';

export function Login() {
  const { login } = useSesion();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [enviando, setEnviando] = useState(false);

  const enviar = async (e: FormEvent) => {
    e.preventDefault();
    setEnviando(true);
    setError('');
    try {
      await login(email, password);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEnviando(false);
    }
  };

  return (
    <div className="login">
      <section className="login-hero">
        <div className="login-marca">
          <Logo tam={72} />
          <div>
            <div className="login-nombre">B-Factura</div>
            <div className="login-by">BY B-SYSTEM</div>
          </div>
        </div>
        <h1>Facturación electrónica inteligente</h1>
        <p>
          Emití, gestioná y protegé tus documentos electrónicos: válidos ante SIFEN, firmados digitalmente, con KuDE en PDF
          y QR. Integrá tu sistema por API o usá el panel web.
        </p>
        <a className="login-web" href="https://factura.b-systems.cc" target="_blank" rel="noreferrer">factura.b-systems.cc</a>
      </section>
      <section className="login-form">
        <form onSubmit={enviar}>
          <h1>Iniciar sesión</h1>
          <Alerta>{error}</Alerta>
          <label className="f">
            Usuario o correo
            <input type="text" autoComplete="username" autoCapitalize="none" value={email} onChange={(e) => setEmail(e.target.value)} required autoFocus />
          </label>
          <label className="f">
            Contraseña
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          <button className="btn btn-primary" disabled={enviando} style={{ justifyContent: 'center' }}>
            {enviando ? 'Ingresando…' : 'Ingresar'}
          </button>
        </form>
      </section>
    </div>
  );
}
