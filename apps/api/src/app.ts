// Aplicación Express (sin arrancar el servidor): la usan index.ts y las pruebas.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { autenticar } from './auth.js';
import { manejadorErrores } from './http.js';
import { sesion } from './rutas/sesion.js';
import { clientes, productos } from './rutas/catalogos.js';
import { timbrados } from './rutas/timbrados.js';
import { empresaActual, empresasAdmin } from './rutas/empresa.js';
import { usuarios } from './rutas/usuarios.js';
import { plantillas } from './rutas/plantillas.js';
import { dashboard, documentos } from './rutas/documentos.js';
import { inutilizaciones } from './rutas/inutilizaciones.js';
import { exportar } from './rutas/exportar.js';

export const app = express();
app.use(cors());
app.use(express.json({ limit: '5mb' }));

// ambientes: a qué SIFEN puede conectarse esta instalación (el panel lo muestra arriba)
app.get('/api/salud', (_req, res) => res.json({ ok: true, servicio: 'kuatiahub-api', ambientes: config.ambientesSifen }));

app.use('/api/auth', sesion);

// Todo lo siguiente requiere sesión (JWT) o API key
const api = express.Router();
api.use(autenticar);
api.use('/empresa', empresaActual);
api.use('/empresas', empresasAdmin);
api.use('/usuarios', usuarios);
api.use('/plantillas', plantillas);
api.use('/clientes', clientes);
api.use('/productos', productos);
api.use('/timbrados', timbrados);
api.use('/documentos', documentos);
api.use('/inutilizaciones', inutilizaciones);
api.use('/exportar', exportar);
api.use('/dashboard', dashboard);
app.use('/api', api);
app.use('/api', (_req, res) => res.status(404).json({ error: 'Ruta no encontrada' }));

// En producción la API también sirve el panel React compilado (apps/web/dist)
const webDist = fileURLToPath(new URL('../../web/dist', import.meta.url));
if (fs.existsSync(path.join(webDist, 'index.html'))) {
  app.use(express.static(webDist, { index: false, maxAge: '1h' }));
  app.get('*', (_req, res) => res.sendFile(path.join(webDist, 'index.html')));
}

app.use(manejadorErrores);

