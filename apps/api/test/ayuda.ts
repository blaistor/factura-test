// Ayudas para pruebas de integración: base SQLite temporal y empresas de prueba.
// IMPORTANTE: llamar a usarBaseTemporal() ANTES de importar módulos que usen la base (db.js).
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Crea una base SQLite vacía con el esquema actual y apunta DATABASE_URL a ella. */
export function usarBaseTemporal(nombre: string): () => void {
  const archivo = path.join(raiz, 'prisma', `test-${nombre}.db`);
  for (const f of [archivo, `${archivo}-journal`]) fs.rmSync(f, { force: true });
  const url = `file:./test-${nombre}.db`; // relativo a prisma/schema.prisma
  process.env.DATABASE_URL = url;
  execSync('npx prisma db push --skip-generate --accept-data-loss', {
    cwd: raiz,
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
  return () => {
    for (const f of [archivo, `${archivo}-journal`]) fs.rmSync(f, { force: true });
  };
}

/** Empresa lista para emitir (certificado autofirmado de desarrollo, CSC genérico, timbrado de facturas). */
export async function crearEmpresa(ruc: string, razonSocial: string) {
  const { prisma } = await import('../src/db.js');
  const { cifrar } = await import('../src/cifrado.js');
  const { calcularDV } = await import('../src/sifen/dv.js');
  const { generarCertificadoDesarrollo } = await import('../src/sifen/certificado.js');
  const p12 = generarCertificadoDesarrollo(razonSocial, 'clave');
  return prisma.empresa.create({
    data: {
      ruc, dv: calcularDV(ruc), razonSocial, tipoContribuyente: 2,
      direccion: 'Calle 1', departamentoCodigo: 1, departamentoDesc: 'CAPITAL', ciudadCodigo: 1, ciudadDesc: 'ASUNCION (DISTRITO)',
      telefono: '021000000', email: 'a@b.test', actividadCodigo: '62010', actividadDesc: 'PROGRAMACION',
      ambiente: 'test', soloPruebas: true, idCsc: '0001',
      cscCifrado: cifrar('ABCD0000000000000000000000000000'),
      certificadoCifrado: cifrar(p12), certPasswordCifrado: cifrar('clave'),
      timbrados: { create: { numero: '12345678', fechaInicio: new Date('2026-01-01T12:00:00Z'), rangoHasta: 9999999 } },
    },
    include: { timbrados: true },
  });
}

export const FACTURA = {
  receptor: { contribuyente: false, tipoOperacion: 2, tipoDocIdentidad: 1, numeroDocumento: '1234567', razonSocial: 'Juan Pérez' },
  items: [{ descripcion: 'Servicio', cantidad: 1, precioUnitario: 110000, tasaIva: 10 }],
  enviar: false,
};
