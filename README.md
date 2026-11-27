# B-Factura by B-System — intermediario de facturación electrónica (SIFEN Paraguay)

Plataforma multiempresa para emitir documentos electrónicos ante SIFEN (DNIT):
XML v150, firma digital, CDC, QR, KuDE en PDF, envío sincrónico y por lote, consulta, cancelación,
inutilización, envío por correo, conservación de XML (ZIP por período) y API para integraciones.

## Estructura

```
apps/api   Node.js + TypeScript + Express + Prisma
  src/sifen/        núcleo SIFEN (DV, CDC, IVA, XML, firma, QR, SOAP, eventos)
  src/servicios/    emisión, NC, NR, inutilización, correo, exportación y KuDE
  src/rutas/        endpoints REST
apps/web   Panel React + Vite
Dockerfile, docker-compose.yml   despliegue (app + PostgreSQL)
```

## Desarrollo local

```bash
cp apps/api/.env.example apps/api/.env   # y generar MASTER_KEY / JWT_SECRET
npm run setup                            # instala, crea la base SQLite y datos demo
npm run dev                              # API :4000 + panel :5173
npm test                                 # pruebas del núcleo SIFEN
```

Usuarios de desarrollo: ver `SEED_*` en `apps/api/.env.example`.
La empresa demo trae un certificado **autofirmado**: sirve para firmar y ver el KuDE, pero SIFEN lo rechaza.

## Producción (VPS con Docker)

```bash
docker network create proxy              # una sola vez
cp .env.production.example .env          # completar con valores de: openssl rand -hex 32
docker compose up -d --build
```

La app escucha en el puerto 4000 (`APP_BIND` en `.env`: `0.0.0.0` para la LAN, `127.0.0.1` detrás de un proxy HTTPS).
Los datos de PostgreSQL quedan en `DB_DATA_DIR` (por defecto `/srv/containers/kuatiahub/postgres`). Respaldar la base (`pg_dump`) **y** el `.env`:
sin `MASTER_KEY` no se pueden descifrar los certificados guardados.

## API de integración

Generar la API key en Configuración y enviar `X-API-Key`:

```bash
curl -X POST https://SU-DOMINIO/api/documentos -H "X-API-Key: kh_..." -H "Content-Type: application/json" -d '{
  "receptor": {"contribuyente": true, "ruc": "80012345", "razonSocial": "CLIENTE S.A.", "tipoOperacion": 1},
  "items": [{"descripcion": "Servicio", "cantidad": 1, "precioUnitario": 110000, "tasaIva": 10}],
  "enviar": true
}'
```

Otros endpoints: `GET /api/documentos`, `GET /api/documentos/:id/kude`, `GET /api/documentos/:id/xml`,
`POST /api/documentos/:id/enviar`, `POST /api/documentos/:id/consultar`, `POST /api/documentos/:id/cancelar`.

## Para pasar a producción con SIFEN

1. RUC habilitado como facturador electrónico, timbrado electrónico y CSC (Marangatu).
2. Certificado digital de una prestadora habilitada (.p12), cargado en Configuración.
3. Probar en `ambiente: test` y validar el XML contra los XSD v150 hasta tener aprobaciones.
4. Completar las tablas (unidades de medida, departamentos/ciudades) desde el Manual Técnico.

Manual completo (estructura, modelo de datos, flujos SIFEN, API, despliegue y paso a producción): ver `MANUAL.md`.

Pendiente: nota de débito, autofactura y B2G. Ver la sección 13 de `MANUAL.md`.
