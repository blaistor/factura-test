import { app } from './app.js';
import { config } from './config.js';
import { revisarLotesPendientes } from './servicios/emision.js';

app.listen(config.port, () => {
  console.log(`B-Factura API escuchando en http://localhost:${config.port}`);
});

// Documentos enviados por lote: consulta su resultado cada minuto hasta que SIFEN los procese
let revisando = false;
setInterval(() => {
  if (revisando) return;
  revisando = true;
  revisarLotesPendientes()
    .catch((e) => console.error('Revisión de lotes:', e instanceof Error ? e.message : e))
    .finally(() => (revisando = false));
}, 60_000).unref();
