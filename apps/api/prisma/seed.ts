// Datos de desarrollo: superadmin del intermediario + empresa demo lista para emitir.
// Las credenciales salen de .env (ver .env.example).
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import { prisma } from '../src/db.js';
import { cifrar } from '../src/cifrado.js';
import { calcularDV } from '../src/sifen/dv.js';
import { cargarCertificado, generarCertificadoDesarrollo } from '../src/sifen/certificado.js';

const prod = process.env.NODE_ENV === 'production';
const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@kuatiahub.test';
const adminPass = process.env.SEED_ADMIN_PASSWORD ?? (prod ? '' : 'admin1234');
const demoEmail = process.env.SEED_DEMO_EMAIL ?? 'demo@kuatiahub.test';
const demoPass = process.env.SEED_DEMO_PASSWORD ?? 'demo1234';
// La empresa demo (con certificado autofirmado) solo se crea si SEED_DEMO=true
const crearDemo = process.env.SEED_DEMO === 'true';

/** Migra el modelo antiguo (usuario.empresaId, rol "emisor") a asignaciones. Idempotente. */
async function migrarUsuarios() {
  const antiguos = await prisma.usuario.findMany({ where: { empresaId: { not: null } } });
  for (const u of antiguos) {
    await prisma.usuarioEmpresa.upsert({
      where: { usuarioId_empresaId: { usuarioId: u.id, empresaId: u.empresaId! } },
      update: {},
      create: { usuarioId: u.id, empresaId: u.empresaId! },
    });
    await prisma.usuario.update({ where: { id: u.id }, data: { empresaId: null } });
  }
  const { count } = await prisma.usuario.updateMany({ where: { rol: 'emisor' }, data: { rol: 'usuario' } });
  if (antiguos.length || count) console.log(`Usuarios migrados: ${antiguos.length} asignaciones, ${count} roles`);
}

async function main() {
  await migrarUsuarios();
  if (adminPass.length < 8) throw new Error('SEED_ADMIN_PASSWORD debe tener al menos 8 caracteres');
  await prisma.usuario.upsert({
    where: { email: adminEmail },
    update: {},
    create: { email: adminEmail, nombre: 'Administrador', rol: 'superadmin', passwordHash: await bcrypt.hash(adminPass, 10) },
  });
  if (!crearDemo) {
    console.log('Superadmin listo (sin empresa demo).');
    return;
  }

  const ruc = '80000000'; // RUC ficticio de pruebas
  const existe = await prisma.empresa.findUnique({ where: { ruc } });
  if (existe) {
    console.log('Seed ya aplicado.');
    return;
  }

  // Certificado autofirmado: permite firmar y generar KuDE localmente (SIFEN lo rechazará).
  const certPass = 'desarrollo';
  const p12 = generarCertificadoDesarrollo('EMPRESA DEMO S.A.', certPass);
  const info = cargarCertificado(p12, certPass);

  const empresa = await prisma.empresa.create({
    data: {
      ruc,
      dv: calcularDV(ruc),
      razonSocial: 'EMPRESA DEMO S.A.',
      nombreFantasia: 'Demo',
      tipoContribuyente: 2,
      direccion: 'Avda. Mcal. López',
      numeroCasa: '1234',
      departamentoCodigo: 1,
      departamentoDesc: 'CAPITAL',
      ciudadCodigo: 1,
      ciudadDesc: 'ASUNCION (DISTRITO)',
      telefono: '021000000',
      email: 'facturacion@demo.test',
      actividadCodigo: '62010',
      actividadDesc: 'ACTIVIDADES DE PROGRAMACIÓN INFORMÁTICA',
      ambiente: 'test',
      idCsc: '0001',
      // CSC genérico publicado por la DNIT para el ambiente de pruebas
      cscCifrado: cifrar('ABCD0000000000000000000000000000'),
      certificadoCifrado: cifrar(p12),
      certPasswordCifrado: cifrar(certPass),
      certificadoTitular: info.titular + ' (DESARROLLO)',
      certificadoVence: info.vence,
      asignaciones: {
        create: {
          usuario: { create: { email: demoEmail, nombre: 'Usuario Demo', rol: 'admin', passwordHash: await bcrypt.hash(demoPass, 10) } },
        },
      },
      timbrados: {
        create: { numero: '12345678', fechaInicio: new Date('2026-01-01T12:00:00Z'), establecimiento: '001', puntoExpedicion: '001' },
      },
      clientes: {
        create: [
          { contribuyente: true, tipoContribuyente: 2, ruc: '80012345', dv: calcularDV('80012345'), razonSocial: 'CLIENTE CORPORATIVO S.A.', tipoOperacion: 1, email: 'compras@cliente.test' },
          { contribuyente: false, tipoDocIdentidad: 1, numeroDocumento: '1234567', razonSocial: 'Juan Pérez', tipoOperacion: 2 },
        ],
      },
      productos: {
        create: [
          { codigo: 'SRV-001', descripcion: 'Servicio de desarrollo web (hora)', precio: 150000, tasaIva: 10 },
          { codigo: 'PRD-001', descripcion: 'Licencia de software anual', precio: 1100000, tasaIva: 10 },
          { codigo: 'PRD-002', descripcion: 'Libro técnico', precio: 105000, tasaIva: 5 },
          { codigo: 'PRD-003', descripcion: 'Curso exento', precio: 300000, tasaIva: 0 },
        ],
      },
    },
  });
  console.log(`Seed listo. Empresa demo: ${empresa.razonSocial} (RUC ${empresa.ruc}-${empresa.dv})`);
}

main().finally(() => prisma.$disconnect());
