import 'dotenv/config';

const prod = process.env.NODE_ENV === 'production';

function leer(nombre: string, porDefectoDev: string): string {
  const v = process.env[nombre];
  if (v) return v;
  if (prod) throw new Error(`Falta la variable de entorno ${nombre}`);
  console.warn(`[config] ${nombre} no definida, usando valor de desarrollo`);
  return porDefectoDev;
}

/**
 * Ambientes SIFEN a los que ESTA instalación puede conectarse: "test", "prod" o "test,prod".
 * Por defecto solo pruebas: la instalación de producción debe declararlo explícitamente.
 */
function ambientesPermitidos(): ('test' | 'prod')[] {
  const lista = (process.env.SIFEN_AMBIENTES ?? 'test')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const malos = lista.filter((a) => a !== 'test' && a !== 'prod');
  if (malos.length || !lista.length) throw new Error(`SIFEN_AMBIENTES inválido: use "test", "prod" o "test,prod"`);
  return [...new Set(lista)] as ('test' | 'prod')[];
}

export const config = {
  port: Number(process.env.PORT ?? 4000),
  ambientesSifen: ambientesPermitidos(),
  jwtSecret: leer('JWT_SECRET', 'dev-secret'),
  masterKey: leer('MASTER_KEY', '0'.repeat(64)),
};

if (!/^[0-9a-f]{64}$/i.test(config.masterKey)) throw new Error('MASTER_KEY debe tener 64 caracteres hexadecimales');
