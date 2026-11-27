# B-Factura — Manual del proyecto

**B-Factura by B-System** · factura.b-systems.cc · antes llamado KuatiaHub. Los nombres técnicos
(carpetas `/opt/kuatiahub`, contenedores `kuatiahub-*`, base de datos `kuatiahub`) no cambiaron.

Intermediario de facturación electrónica para SIFEN (DNIT, Paraguay). Multiempresa: un mismo
servidor emite documentos electrónicos para varias empresas, cada una con su certificado, CSC,
timbrados, clientes, productos y plantillas.

Estado al 25/11/2026:
- **Pruebas** (`:4000`, sifen-test): en uso para probar cada cambio antes de producción.
- **Producción** (`:4001`, SIFEN real): en uso. Empresa RUC 3479296-1 con CSC real y envío por lote;
  facturas 001-001-0000001 a 0000003 aprobadas (emitidas por el usuario).
- Últimos cambios (en pruebas y producción desde el 25/11/2026): factura a crédito con plazo y
  vencimiento y resumen antes de emitir (6.1.1), columna Tipo en "Últimos documentos" de Inicio e
  importes de las tarjetas de Inicio en una sola línea.

---

## 1. Qué hace

| Función | Detalle |
|---|---|
| Documentos | Factura electrónica (1), Nota de crédito (5), Nota de remisión (7) |
| SIFEN | XML v150, firma XMLDSig con el certificado de la empresa, CDC de 44 dígitos, QR con CSC, envío sincrónico y por lote (asincrónico), consulta, evento de cancelación, consulta de RUC |
| KuDE | PDF en A4 o ticket de 80 mm, con plantillas por empresa y tipo de documento |
| Operaciones | B2B, B2C, B2F (exterior), exentas, IVA 5 % / 10 % / mixto, guaraníes y dólares, contado y crédito |
| Panel web | Emitir, listar y filtrar documentos, catálogos, configuración, timbrados, plantillas, empresas y usuarios |
| API | Integración por `X-API-Key` para que el sistema de cada empresa emita directo |

---

## 2. Arquitectura

```
 Navegador (panel React)          Sistema de la empresa (API key)
            │  JWT                              │  X-API-Key
            └──────────────┬────────────────────┘
                           ▼
              ┌───────────────────────────┐
              │  app  (Node 22 + Express) │  4000 pruebas / 4001 prod
              │  /api/*  + panel estático │
              └─────┬──────────────┬──────┘
                    │ Prisma       │ HTTPS + certificado (TLS mutuo)
                    ▼              ▼
             PostgreSQL 16     SIFEN  sifen-test.set.gov.py  (pruebas)
             (contenedor db)          sifen.set.gov.py       (producción)
```

- **Un solo contenedor `app`**: sirve la API en `/api` y el panel compilado en el resto de rutas.
- **Base de datos**: PostgreSQL en el servidor y SQLite en desarrollo. El `Dockerfile` cambia el proveedor al compilar.
- **Esquema**: no hay migraciones. Al arrancar, el contenedor ejecuta `prisma db push`, que agrega columnas y tablas nuevas, y después el `seed`, que asegura que exista el superadmin.

---

## 3. Estructura de carpetas

```
/
├── Dockerfile                  Imagen de producción (compila API + panel, Postgres)
├── docker-compose.yml          Servicios: db (PostgreSQL) y app
├── .env.production.example     Variables para el servidor (copiar a .env)
├── package.json                Workspaces: apps/api y apps/web
├── README.md                   Resumen corto
├── MANUAL.md                   Este manual
│
├── apps/api/                   ── BACKEND ──────────────────────────────
│   ├── prisma/
│   │   ├── schema.prisma       Modelo de datos (ver sección 4)
│   │   └── seed.ts             Crea superadmin y, en desarrollo, empresa demo
│   ├── src/
│   │   ├── app.ts              Express: montaje de rutas y del panel (lo usan index y las pruebas)
│   │   ├── index.ts            Arranque del servidor
│   │   ├── config.ts           Lee las variables de entorno
│   │   ├── db.ts               Cliente Prisma
│   │   ├── auth.ts             JWT, API key, roles, empresa activa (X-Empresa-Id)
│   │   ├── http.ts             Errores HTTP y manejador de errores (zod → 400)
│   │   ├── cifrado.ts          AES-256-GCM con MASTER_KEY (certificados, CSC)
│   │   │
│   │   ├── sifen/              ── Núcleo SIFEN (sin base de datos, probado) ──
│   │   │   ├── constantes.ts   URLs test/prod, rutas WSDL, tablas del Manual Técnico
│   │   │   ├── dv.ts           Dígito verificador del RUC (módulo 11)
│   │   │   ├── cdc.ts          CDC de 44 dígitos y código de seguridad
│   │   │   ├── calculos.ts     IVA por ítem, subtotales, totales, redondeo PYG/USD
│   │   │   ├── fechas.ts       Fechas en hora de Asunción, formato SIFEN
│   │   │   ├── xml.ts          XML del DE (factura, NC, NR), actividades del emisor
│   │   │   ├── firma.ts        Firma y verificación XMLDSig (RSA-SHA256)
│   │   │   ├── certificado.ts  Lectura del .p12/.pfx; certificado autofirmado para desarrollo
│   │   │   ├── qr.ts           URL del QR con hash del CSC
│   │   │   ├── eventos.ts      Evento de cancelación firmado
│   │   │   └── soap.ts         Cliente SOAP: enviar, lote, consultas, evento, consulta RUC; ZIP
│   │   │
│   │   ├── servicios/          ── Casos de uso ──
│   │   │   ├── emision.ts      Factura: validar, numerar, firmar, QR, guardar, enviar;
│   │   │   │                   consultar, cancelar, corregir y reenviar; ambiente seguro
│   │   │   ├── notaCredito.ts  NC sobre factura aprobada (control de saldo acreditable)
│   │   │   ├── remision.ts     NR con datos de traslado, vehículo y transportista
│   │   │   ├── inutilizacion.ts Inutilización de rangos de números
│   │   │   ├── correo.ts       Envío del KuDE y el XML por correo (SMTP de la empresa)
│   │   │   ├── exportacion.ts  ZIP de XML por período (conservación)
│   │   │   └── kude.ts         PDF del KuDE (A4 / ticket) con plantillas
│   │   │
│   │   └── rutas/              ── Endpoints REST (ver sección 8) ──
│   │       ├── sesion.ts       login, me, cambio de contraseña
│   │       ├── empresa.ts      empresa activa, CSC, certificado, API key, consulta RUC;
│   │       │                   administración de empresas y bloqueo de pruebas
│   │       ├── usuarios.ts     usuarios y asignación a empresas
│   │       ├── catalogos.ts    clientes y productos
│   │       ├── timbrados.ts    timbrados habilitados y rangos
│   │       ├── plantillas.ts   plantillas del KuDE y vista previa
│   │       ├── inutilizaciones.ts rangos inutilizados
│   │       ├── exportar.ts     descarga del ZIP de XML
│   │       └── documentos.ts   emitir, listar, KuDE, XML, enviar, consultar, cancelar,
│   │                           NC, NR, corregir y reenviar; panel de inicio
│   └── test/                   (npm test: 153 pruebas, incluidos los casos de AVOX en avox.test.ts, de TRAX en trax.test.ts, el envío por correo en correo.test.ts, el envío por lote en lote.test.ts y la conservación de XML en conservacion.test.ts, las facturas a crédito en credito.test.ts, las respuestas a errores del cliente en respuestas.test.ts; SIFEN simulado, nada sale del equipo)
│       ├── sifen.test.ts       DV, CDC, cálculos, XML, firma, QR, NC, actividades, evento
│       ├── bloqueo.test.ts     Bloqueo de pruebas y candado por instalación
│       ├── envio.test.ts       Cortes de conexión, verificación por CDC, duplicados, numeración
│       ├── aislamiento.test.ts Aislamiento entre empresas por todas las rutas de la API
│       └── ayuda.ts            Base SQLite temporal y empresas de prueba
│
└── apps/web/                   ── PANEL (React + Vite) ─────────────────
    ├── public/favicon.svg      Ícono de B-Factura
    └── src/
        ├── main.tsx, App.tsx   Arranque, menú lateral, rutas
        ├── api.ts              fetch con token y empresa activa
        ├── sesion.tsx          Sesión, selector de empresa
        ├── componentes.tsx     Logo, Alerta, Modal, useDatos (con caché), useDemorado, estados
        ├── formato.ts          Moneda y fechas
        ├── tipos.ts            Tipos compartidos
        ├── styles.css          Estilos (colores de B-Factura)
        └── paginas/
            ├── Login.tsx
            ├── Inicio.tsx                 Resumen del día / mes
            ├── NuevaFactura.tsx
            ├── NuevaNotaCredito.tsx       Elegir factura → formulario de NC
            ├── NotaCredito.tsx            Formulario de NC (ventana o en página)
            ├── NuevaRemision.tsx
            ├── Documentos.tsx             Lista, filtros, acciones por documento
            ├── Catalogos.tsx              Clientes y productos
            ├── Configuracion.tsx          Bloqueo, datos del emisor, certificado, CSC, API key
            ├── ConfigCorreo.tsx           Servidor de correo (SMTP)
            ├── ExportarXml.tsx            Conservación de XML (descarga del ZIP)
            ├── Inutilizaciones.tsx        Rangos inutilizados
            ├── FormEmpresa.tsx            Formulario del emisor + actividades económicas
            ├── TimbradosHabilitados.tsx
            ├── Plantillas.tsx
            ├── Empresas.tsx
            └── Usuarios.tsx
```

---

## 4. Modelo de datos

| Tabla | Para qué | Campos clave |
|---|---|---|
| **Empresa** | Emisor | `ruc` (sin DV, único), `dv`, `razonSocial`, dirección y códigos de departamento/ciudad, `actividadCodigo`/`actividadDesc` (principal), `actividadesSecundarias` (JSON, hasta 8 más), `ambiente` (`test`/`prod`), `soloPruebas`, `envioLote`, `idCsc` + `cscCifrado`, `certificadoCifrado` + `certPasswordCifrado`, `apiKeyHash` |
| **Timbrado** | Timbrado + rango por tipo y punto | `numero`, `fechaInicio`, `tipoDocumento`, `establecimiento`, `puntoExpedicion`, `rangoDesde`/`rangoHasta`, `ultimoNumero`, `activo`. Único por empresa + número + tipo + establecimiento + punto |
| **Documento** | Cada DE emitido | `tipoDocumento`, `numeroCompleto` (001-001-0000001), `cdc` (único), `estado`, `xmlFirmado`, `qrUrl`, `datosJson` (copia de emisor, receptor e ítems para el KuDE), respuesta de SIFEN, `loteProtocolo` (número de lote), `documentoOrigenId` (NC/NR → factura), `notificarMail` y resultado del correo (`correoEstado`: `enviado`/`error`/`sin_correo`, `correoPara`, `correoMensaje`, `correoEnviadoAt`) |
| **Evento** | Cancelaciones | `tipo`, `motivo`, `estado`, XML enviado y respuesta |
| **TransmisionSifen** | Historial de cada envío de un documento a SIFEN (nunca se borra) | `tipo` (`sincronico`, `lote`, `consulta_lote`), `xmlEnviado`, `respuesta`, `estado`, `codigo`, `mensaje`, `loteProtocolo`, `createdAt` |
| **Inutilizacion** | Rangos de números inutilizados ante SIFEN | `timbradoId` (caja y tipo), `desde`, `hasta`, `motivo`, `estado` (`enviando`/`aprobado`/`rechazado`/`error`), `idEvento`, XML y respuesta |
| **ConfigCorreo** | Servidor de correo (SMTP) de la empresa | `host`, `puerto`, `seguro`, `usuario`, `passwordCifrado` (nunca se devuelve), `remitente`, `copiaOculta`, `envioAutomatico`, `activo`. Tabla aparte para que la contraseña nunca quede en la copia del emisor de cada documento |
| **Cliente** | Receptores | contribuyente o no, RUC+DV o documento, `tipoOperacion` (1 B2B, 2 B2C, 3 B2G, 4 B2F), `pais` |
| **Producto** | Ítems | `codigo` (único por empresa), `unidadMedida`, `precio` (IVA incluido), `tasaIva` (10/5/0) |
| **Plantilla** | Diseño del KuDE | `tipoDocumento`, `formato` (A4/TICKET), fuente, color, logo, textos, columnas visibles, `porDefecto` |
| **Usuario** / **UsuarioEmpresa** | Acceso | `rol`, empresas asignadas |

**Estados de un documento:** `generado` → `enviado` (envío en curso) → `aprobado` / `aprobado_obs` / `rechazado`;
`en_lote` (enviado por lote, SIFEN lo está procesando, ver 6.6.1); `error_envio` (sin respuesta de SIFEN:
resultado incierto, ver 6.6); `cancelado` (evento de cancelación aprobado).

**Numeración:** atómica por timbrado (`ultimoNumero + 1` en una transacción). Nunca pasa de
`rangoHasta`, aunque se emita a la vez. Si la emisión falla antes de guardar el documento, el
número se devuelve. Para emitir se usa el primer timbrado **activo** del tipo de documento.

---

## 5. Roles y seguridad

| Rol | Alcance |
|---|---|
| `superadmin` | Todas las empresas. Crea empresas, quita o pone el bloqueo de pruebas |
| `admin` | Sus empresas asignadas. Configuración, timbrados, plantillas, usuarios |
| `usuario` | Una empresa. Emite y consulta |
| `api` | Integración por API key (una empresa) |

- **Panel:** `Authorization: Bearer <JWT>` (12 h). La empresa de trabajo va en `X-Empresa-Id` y se valida contra las asignadas.
- **Integraciones:** `X-API-Key`. En la base solo se guarda su hash SHA-256.
- **Secretos:** el certificado `.p12`, su contraseña y el CSC se guardan cifrados con AES-256-GCM y `MASTER_KEY`. La API nunca los devuelve.
- **Bloqueo "Solo ambiente de pruebas":** mientras está activo, `ambienteSeguro()` impide cualquier conexión a producción, aunque el ambiente diga `prod`. Solo el superadmin lo quita, y al activarlo fuerza `test`.
- **Aislamiento entre empresas:** toda consulta y cambio filtra por la empresa de la solicitud
  (de la sesión o de la API key, que ignora `X-Empresa-Id`). Un id de otra empresa responde 404,
  sin revelar si existe. Un admin solo ve y gestiona usuarios de rol `usuario` de sus empresas.
  Probado en `test/aislamiento.test.ts`: tres actores de la empresa A (admin, usuario, API key)
  intentan leer, modificar y usar datos de B por todas las rutas. B queda idéntica y nada se envía a SIFEN.

> Sin `MASTER_KEY` no se pueden descifrar los certificados guardados. Respáldela junto con la base.

---

## 6. Flujos SIFEN

### 6.1 Factura
1. Se validan los datos (zod), el receptor (cliente o datos sueltos) y los ítems (producto o libres).
2. Se calculan IVA y totales.
3. Se toma el siguiente número del timbrado activo y se genera el CDC (tipo 01).
4. Se arma el XML v150 y se firma con el certificado de la empresa.
5. Se calcula el QR con el CSC y se agrega al XML.
6. Se guarda el documento con estado `generado`.
7. Si `enviar: true`, se envía a SIFEN (`recibe.wsdl`) y el estado pasa a `aprobado` o `rechazado` con el código y mensaje de la respuesta.

### 6.1.1 Factura a crédito
- Se indica el **plazo en días** (`plazoDias`) y/o la **fecha de vencimiento** (`vencimiento`, AAAA-MM-DD), contados
  desde la fecha de emisión en hora de Paraguay. Con uno solo, el otro se calcula. Si vienen los dos, deben coincidir.
- Se rechaza antes de emitir, sin consumir número: crédito sin plazo ni vencimiento, plazo y vencimiento que no
  coinciden, vencimiento igual o anterior a la emisión, fecha inexistente, plazo fuera de 1 a 3650 días.
- XML: `iCondOpe` 2, `gPagCred` con `iCondCred` 1 (Plazo) y `dPlazoCre` "30 días". El formato SIFEN no tiene campo de
  vencimiento para el crédito a plazo: la fecha se guarda en el documento (`datosJson`) y se imprime en el KuDE
  ("Plazo: 30 días · Vence: 24/12/2026", en A4 y ticket). "Corregir y reenviar" conserva plazo y vencimiento.
- Contado: los datos de crédito se descartan aunque lleguen (no van al XML ni se guardan).
- Por compatibilidad, la API acepta también solo `plazoCredito` (texto): "45 días" se toma como 45 días con su
  vencimiento; un texto libre ("Fin de mes") va tal cual, sin vencimiento.
- Panel: al elegir **Crédito** aparecen Plazo del crédito (con atajos de 15, 30, 60 y 90 días) y Fecha de vencimiento,
  sincronizados. Antes de emitir se muestra un resumen: caja, cliente, condición, plazo y vencimiento (o forma de pago),
  moneda, total, envío a SIFEN y los datos de la condición que van al XML.

### 6.2 Nota de crédito (tipo 5)
La factura que se acredita se indica de una de tres formas:

| Forma | Cuándo | `gCamDEAsoc` |
|---|---|---|
| `documentoOrigenId` | Factura emitida y aprobada en B-Factura. Los ítems salen de ella | `iTipDocAso` 1 + `dCdCDERef` |
| `cdcAsociado` | Factura electrónica emitida **fuera** de B-Factura (sistema anterior). Receptor e ítems van completos | `iTipDocAso` 1 + `dCdCDERef` |
| `documentoImpreso` | Factura **preimpresa** (no electrónica). Receptor e ítems van completos | `iTipDocAso` 2 + `dNTimDI`, `dEstDocAso`, `dPExpDocAso`, `dNumDocAso`, `iTipoDocAso` 1 (`dDTipoDocAso`), `dFecEmiDI` |

- Con `documentoOrigenId`: solo sobre una factura `aprobado`/`aprobado_obs`. Por ítem se elige la cantidad y, si hace falta, un precio menor. Nunca supera lo facturado ni el saldo: total de la factura menos las NC vigentes. Las NC rechazadas o canceladas no cuentan.
- Con `cdcAsociado`: el CDC debe ser válido (dígito verificador), de una factura (empieza con `01`) y del RUC del emisor. Si esa factura sí está en B-Factura, se vincula y se controla el saldo igual que arriba. Si no está, **el saldo no se puede controlar**: lo controla el ERP.
- El receptor debe estar identificado (SIFEN rechaza NC a "Sin Nombre", código 1331).
- El XML lleva `gCamNCDE` (motivo). No lleva condición de operación.
- Se emite con el timbrado activo de tipo 5, o el de la caja indicada (`establecimiento`/`puntoExpedicion`). Admite `numero` del ERP con las mismas reglas que la factura (8.1).

### 6.3 Nota de remisión (tipo 7)
- El destinatario puede salir de una factura de origen, de un cliente o de datos cargados a mano. Las direcciones necesitan departamento y ciudad.
- Lleva `gCamNRE` (motivo, responsable, km) y `gTransp` (fechas, salida, entrega, vehículo, transportista y chofer). No lleva montos: el QR va con totales 0.
- Si el motivo es "Traslado por ventas" y no hay factura, se pide la fecha prevista de la factura (`dFecEm`).
- Con el motivo 7 ("Traslado entre locales de la empresa") el destinatario debe ser la propia empresa (mismo RUC).
  Si no, se rechaza con 400 antes de emitir, sin consumir número (SIFEN la rechazaría con 2606).

### 6.4 Cancelación
- Solo documentos aprobados.
- Se envía un evento firmado: `gGroupGesEve` → `rGesEve` → `rEve Id=N`. El `Id` es correlativo por empresa.
- La respuesta `0600` significa evento registrado y el documento pasa a `cancelado`.

### 6.4.1 Inutilización de números
- Para números que **no se van a usar**: saltos de la numeración del ERP o números de documentos rechazados.
  Los documentos aprobados no se inutilizan: se cancelan (6.4).
- Se elige la caja y tipo de documento (un rango de Timbrados), desde, hasta y motivo. Se envía el evento
  firmado `rGeVeInu` (`dNumTim`, `dEst`, `dPunExp`, `dNumIn`, `dNumFin`, `iTiDE`, `mOtEve`). El `Id` del evento
  es correlativo por empresa, compartido con las cancelaciones.
- No se puede inutilizar si el rango tiene documentos generados, enviados, con error de envío, aprobados o
  cancelados, si se superpone con otra inutilización aprobada o si sale del rango del timbrado.
- Mientras se envía y una vez aprobada, esos números **no se usan más**: la numeración automática los salta,
  el ERP recibe 409 si manda uno de ellos, y un documento rechazado con ese número ya no se puede corregir ni reenviar.
- Si SIFEN la rechaza, los números quedan libres.
- Panel: **Rangos inutilizados**. API: `POST /inutilizaciones`.

### 6.4.2 Envío del KuDE por correo
- Cada empresa configura su servidor de correo en **Configuración → Correo** (servidor SMTP, puerto, usuario,
  contraseña, remitente). La contraseña la carga el usuario; se guarda cifrada y no se vuelve a mostrar.
  "Enviar prueba" verifica la configuración.
- Se envía **solo cuando SIFEN aprueba** el documento: el KuDE en PDF (con la plantilla por defecto) y el XML firmado,
  al correo del receptor. Asunto: `Factura electrónica N° 001-001-0000001 - RAZÓN SOCIAL`. En la empresa de pruebas
  el asunto empieza con `[PRUEBA - sin validez fiscal]`.
- Cuándo: si la emisión trae `notificarMail: true`; o, si la empresa tiene **envío automático**, siempre, salvo que la
  emisión traiga `notificarMail: false`.
- Un error de correo **nunca** afecta al documento: queda aprobado y el resultado se anota (`correoEstado`).
  En Documentos se ve "✉ Enviado a…", "Cliente sin correo" o "Error al enviar", y el botón **Correo** lo envía o
  reenvía (a otros destinatarios si se indican).

### 6.5 Corregir y reenviar
- Para documentos `rechazado`, `error_envio` o `generado`. Se pueden corregir los datos del receptor.
- Se vuelve a generar y firmar el XML con el **mismo número y el mismo CDC** (el CDC no incluye
  al receptor) y se reenvía. SIFEN no registra los rechazados (consulta: `0420`), por eso el mismo
  CDC se puede volver a usar.
- Si el documento tenía **error de envío**, antes se consulta el CDC (ver 6.6). Si SIFEN ya lo
  había aprobado, **no se corrige**: queda aprobado tal cual, y para cambiarlo hay que emitir una
  nota de crédito o cancelarlo. Si no se puede verificar, no se corrige.
- Corregir reemplaza el XML **vigente** del documento, pero el XML que se había transmitido y la respuesta
  de SIFEN quedan en el historial de transmisiones (ver 6.7).

### 6.6 Errores de comunicación con SIFEN
Un corte o tiempo agotado no significa que SIFEN no haya recibido el documento: pudo aprobarlo
y la respuesta perderse. Reglas del sistema (probadas en `test/envio.test.ts` y verificadas
contra sifen-test):

| Situación | Qué hace el sistema |
|---|---|
| Corte o tiempo agotado al enviar | Queda `error_envio`. Mismo número, CDC y XML. **No reintenta solo** |
| "Enviar" un documento con `error_envio` | Primero **consulta el CDC**: `0422` → lo marca aprobado **sin reenviar**; `0420` → reenvía el **mismo XML firmado**; sin respuesta → no reenvía y avisa |
| SIFEN responde `1001` (CDC duplicado) | Consulta el CDC y, si existe, lo marca aprobado (antes quedaba "rechazado" por error) |
| Dos clics en "Enviar" a la vez | Solo un envío llega a SIFEN; el otro recibe "ya se está enviando" |
| Envío en curso que nunca terminó (caída del servidor) | Queda `enviado`; pasados 3 minutos se puede reenviar, siempre consultando antes |
| Falla al emitir después de tomar el número | El número se devuelve: no quedan saltos en la numeración |
| Emisiones simultáneas al final del rango | Nunca se pasa de `rangoHasta` |

El CDC **nunca se regenera**: un mismo documento conserva su número y su CDC en todos los reintentos.

> Pendiente: si la respuesta de una **cancelación** se pierde, al reintentarla SIFEN puede contestar
> que el evento ya existe. En ese caso, consulte el documento en ekuatia antes de volver a cancelar.

### 6.6.1 Envío por lote (asincrónico)
En producción, SIFEN puede responder **1264** ("RUC del emisor no está habilitado para utilizar este tipo de
servicio") al envío sincrónico: ese RUC debe enviar **por lote** (`siRecepLoteDE`).
- Si el envío sincrónico recibe 1264, el sistema activa el envío por lote para esa empresa (`Empresa.envioLote`)
  y reenvía en el momento el mismo XML firmado, con el mismo número y el mismo CDC. Desde entonces, todos sus
  documentos van por lote.
- El lote (un documento, comprimido en ZIP) se envía a `/de/ws/async/recibe-lote.wsdl`. SIFEN responde `0300` y un
  número de lote (`dProtConsLote`). El documento queda **"En proceso (lote)"** (`en_lote`, `Documento.loteProtocolo`).
- El resultado se consulta (`siConsLoteDE`, `/de/ws/consultas/consulta-lote.wsdl`) a los pocos segundos en la misma
  solicitud; si sigue en proceso (`0361`), el servidor lo vuelve a consultar **cada minuto**. Con `0362` (concluido) el
  documento queda aprobado o rechazado con el código de SIFEN, y se envía el correo si corresponde.
- En el panel, el botón **Ver resultado del lote** (o `POST /documentos/:id/enviar`) solo consulta: un documento en
  lote **nunca se reenvía** ni se puede corregir mientras SIFEN lo procesa.
- Lote no encontrado o consulta extemporánea (más de 48 h): se decide por la consulta del CDC.
- **El lote valida el hash del QR**, y por lo tanto el CSC. El IdCSC debe corresponder al CSC: en pruebas,
  IdCSC `0001` = `ABCD0000…` e IdCSC `0002` = `EFGH0000…`. En producción se usa el CSC real que entrega la DNIT
  al activar producción; los genéricos de pruebas no sirven.
- Verificado en sifen-test: facturas 001-001-0000018 (guaraníes), 0000019 y 0000020 (dólares) aprobadas por lote;
  0000021 rechazada (1306), corregida y aprobada (0260). En producción la empresa envía por lote desde la factura 1.

### 6.7 Conservación de XML
La normativa pide conservar los XML de todos los documentos transmitidos, incluso los rechazados, y los
de los eventos de cancelación e inutilización.

**Historial de transmisiones (`TransmisionSifen`).** Cada vez que B-Factura transmite un documento se guarda
una fila que nunca se borra ni se modifica:

| Tipo | Cuándo | Qué guarda |
|---|---|---|
| `sincronico` | Envío con `siRecepDE` | XML enviado, respuesta, estado y código. Si se cortó la conexión: estado `error`, sin respuesta, con el mensaje |
| `lote` | Envío con `siRecepLoteDE` | XML enviado, respuesta (`0300` y número de lote) |
| `consulta_lote` | Consulta del lote **con resultado** (concluido, no encontrado o extemporáneo) | Respuesta con el resultado del documento. Las consultas "en proceso" no se guardan |

Así, si un documento se rechaza y se corrige con "Corregir y reenviar", el XML rechazado y su respuesta
siguen guardados. Las cancelaciones (`Evento`) y las inutilizaciones (`Inutilizacion`) ya guardaban su XML
y la respuesta. El historial empieza con esta versión: de los documentos anteriores se conserva el XML
vigente y la última respuesta.

**Exportación (ZIP).** En **Configuración → Conservación de XML** (o `GET /api/exportar/xml?desde=AAAA-MM-DD&hasta=AAAA-MM-DD`,
solo administradores) se descarga un ZIP de la empresa activa con:

| Carpeta | Contenido |
|---|---|
| `documentos/` | `Factura_001-001-0000001_<CDC>.xml` (XML vigente) y `..._respuesta.xml` (última respuesta) |
| `transmisiones/<documento>/` | `001_<fecha>_sincronico_1306_enviado.xml`, `..._respuesta.xml`, en orden: todas las transmisiones, incluidas las rechazadas |
| `eventos/` | `cancelacion_<número>_<CDC>_<fecha>.xml` y su respuesta |
| `inutilizaciones/` | `Inutilizacion_Factura_001-001_0000017-0000017_<fecha>.xml` y su respuesta |
| `indice.csv` | Una línea por archivo: tipo, número, CDC, fecha, estado, código y mensaje (separador `;`, abre en Excel) |

El período toma los documentos por **fecha de emisión** (con todas sus transmisiones y eventos) y las
inutilizaciones por fecha de envío, en hora de Paraguay. Máximo 366 días por descarga. Las fechas de los
nombres de archivo están en hora de Paraguay (`2026-11-24T140509`).

### 6.8 Códigos de SIFEN
| Código | Significado | Solución aplicada |
|---|---|---|
| 0260 | Aprobado | — |
| 0600 | Evento registrado | — |
| 0422 | Consulta: CDC encontrado (aprobado) | Se usa para confirmar envíos sin respuesta |
| 0420 | Consulta: no existe o fue rechazado | El mismo CDC puede reenviarse |
| 1001 | CDC duplicado (ya estaba aprobado) | Se consulta y se marca aprobado |
| 1306 | RUC del receptor no existe | Usar RUC existente (consulta RUC) |
| 1318 | Falta la dirección del receptor (B2F / NR) | Pedir dirección, departamento y ciudad |
| 2382 | Falta `dTotalGs` en moneda extranjera | Se agrega con el tipo de cambio |
| 2602 | Descripción de motivo no coincide con el código | Textos exactos del Manual Técnico |
| 2605 | Falta `dFecEm` | Fecha prevista de factura en NR |
| 2606 | RUC del receptor distinto del emisor (NR por traslado entre locales) | Se rechaza antes de emitir (6.3) |
| 0160 | Consulta RUC demasiado seguida | Reintento automático (3 veces) |
| 0100 | Error inesperado (evento) | Estructura del evento corregida; el motivo se envía sin tildes ni ñ |
| 1331 | NC sobre factura a receptor no identificado | El sistema bloquea la NC sobre facturas a "Sin Nombre" |
| 1264 | RUC no habilitado para este servicio (producción) | Pasa solo al envío por lote (6.6.1) |
| 0300 / 0361 / 0362 | Lote recibido / en proceso / concluido | Ver 6.6.1 |
| 2501 | Hash del QR inválido (lote) | IdCSC y CSC no corresponden: en pruebas `0002` = `EFGH0000…` |
| — | Tabulaciones u otros caracteres de control en descripciones | Se reemplazan por un espacio antes de firmar (en el XML y en lo guardado) |

---

## 7. Panel web

| Menú | Uso |
|---|---|
| Ingreso | Pantalla de B-Factura by B-System con el enlace a factura.b-systems.cc |
| Inicio | Resumen de documentos y montos; el importe de las tarjetas no se parte en dos líneas. "Últimos documentos" muestra el **tipo** (Factura, Nota de crédito, Nota de remisión) para distinguir números repetidos entre tipos. "Facturado este mes" es neto: facturas y notas de débito menos notas de crédito, en hora de Paraguay; los dólares se muestran aparte |
| Nueva factura | Cliente (del catálogo o datos sueltos), ítems, condición (a crédito: plazo y vencimiento, ver 6.1.1), resumen antes de emitir, moneda: guaraníes o dólares con tipo de cambio (el último se recuerda; los precios del catálogo se convierten y se pueden editar) |
| Nota de crédito | Buscar una factura aprobada → motivo, ítems, cantidades y precios |
| Nota de remisión | Destinatario, ítems, traslado, vehículo, transportista |
| Rangos inutilizados | Lista de inutilizaciones (fecha, tipo, caja, números, motivo, estado) y "Inutilizar números" |
| Documentos | Filtros por tipo, establecimiento, punto, estado y texto (cliente, documento, número parcial como `002-0000003`, CDC; sin distinguir mayúsculas). Acciones: KuDE, XML, enviar, consultar, cancelar, NC, remisión, corregir y reenviar, correo (envía el KuDE y el XML), ver resultado del lote. Muestra el resultado del correo |
| Clientes / Productos | Catálogos. Cada cliente lleva su tipo de operación (B2B, B2C, B2F con país). Los productos pueden llevar código de barras |
| Configuración | Bloqueo de pruebas, datos del emisor, tipo de impuesto (IVA o IVA - Renta) y actividades económicas, certificado, CSC, correo (SMTP) para enviar el KuDE, conservación de XML (descarga del ZIP por período), API key |
| Timbrados | Timbrados habilitados y rangos por tipo de documento, establecimiento y punto |
| Plantillas | Diseño del KuDE con vista previa |
| Empresas / Usuarios | Alta de empresas (superadmin) y usuarios con sus empresas |

**Actividades económicas:** se pueden cargar hasta 9. La primera es la principal y es la única
que va en los documentos (XML y KuDE). Con ↑/↓ se cambia el orden.

---

## 8. API REST

Base: `http://SERVIDOR:4000/api`. Todas las rutas, salvo `/salud` y `/auth/login`, requieren JWT o API key.

**Respuestas de error.** Siempre JSON `{"error": "mensaje", "detalle"?: …}`. 400: datos inválidos (con `detalle`
por campo cuando falla el esquema) o JSON mal formado ("JSON inválido…"); 401: sin clave o clave inválida; 404:
ruta o documento inexistente; 409: número ya usado (con la factura existente) o documento en un estado que no
permite la operación (por ejemplo, enviar uno ya aprobado); 413: cuerpo de más de 5 MB; 500: error interno.
Los errores 400 de validación nunca consumen número.

**XML, KuDE y CDC en la respuesta.** Toda emisión (`POST /documentos`, `/notas-credito`, `/remisiones`) responde
con `id`, `numeroCompleto`, `cdc`, `estado`, código y mensaje de SIFEN, y `enlaces: {xml, kude}` (rutas para
descargarlos). Para recibir los archivos en la misma respuesta se agrega `?incluir=xml,kude,respuesta` (o
`"incluir": ["xml", "kude"]` en el cuerpo):

| Valor | Campo en la respuesta |
|---|---|
| `xml` | `xml`: XML firmado (texto, con el QR) |
| `kude` | `kude: {nombre: "<CDC>.pdf", tipo: "application/pdf", base64}`: KuDE en PDF con la plantilla por defecto del tipo de documento (otra con `?plantilla=<id>`) |
| `respuesta` | `respuestaSifen`: XML de la respuesta de SIFEN (`null` si no se envió) |

También en `GET /documentos/:id`, `POST /documentos/:id/enviar` (útil con envío por lote: cuando el resultado llega,
se piden el KuDE y el XML) y `POST /documentos/:id/regenerar`. Un valor desconocido en `incluir` responde 400
antes de emitir, sin consumir número. Si el documento quedó `en_lote`, el XML y el KuDE son los del documento
firmado; el estado final se consulta después con `/enviar`.

**Colección de Postman.** En `postman/` están la colección `B-Factura-Pruebas.postman_collection.json` (43
solicitudes: seguridad, validaciones, facturas contado/crédito/USD, NC, NR, consultas, con verificaciones de cada
respuesta) y el entorno `B-Factura-Pruebas.postman_environment.json` (`baseUrl` de pruebas y `apiKey` vacía, que
carga cada uno). La primera solicitud detiene la corrida si el servidor no es de pruebas. Se corre completa con el
Collection Runner. Verificado el 25/11/2026 contra sifen-test: todo aprobado (0260).

| Método | Ruta | Uso |
|---|---|---|
| GET | `/salud` | Estado del servicio |
| POST | `/auth/login` · GET `/auth/me` · POST `/auth/password` | Sesión |
| GET / PUT | `/empresa` | Datos del emisor (incluye `actividades: [{codigo, descripcion}]`) |
| PUT | `/empresa/csc` · `/empresa/certificado` | CSC; certificado en base64 + contraseña |
| POST | `/empresa/api-key` | Genera una API key nueva (se muestra una sola vez) |
| GET / PUT | `/empresa/correo` | Configuración SMTP `{host, puerto, seguro, usuario, password?, remitente, remitenteNombre?, copiaOculta?, envioAutomatico, activo}`; la contraseña no se devuelve |
| POST | `/empresa/correo/prueba` | Correo de prueba `{para}` |
| GET | `/empresa/consulta-ruc/:ruc` | Consulta el RUC en SIFEN (solo por API; el panel todavía no la usa) |
| GET / POST | `/empresas` | Listar / crear empresas |
| PATCH | `/empresas/:id/solo-pruebas` · `/empresas/:id/activa` | Bloqueo de pruebas; activar o desactivar |
| GET / POST / PUT / DELETE | `/usuarios` | Usuarios |
| GET / POST / PUT / DELETE | `/clientes`, `/productos` | Catálogos |
| GET | `/timbrados`, `/timbrados/habilitados` | Timbrados |
| POST / PUT / PATCH / DELETE | `/timbrados/habilitados/:numero[...]`, `/timbrados/rangos/:id` | Alta, edición y rangos |
| GET / POST / PUT / DELETE | `/plantillas` · POST `/plantillas/previsualizar` | Plantillas del KuDE |
| GET | `/documentos?tipo=&establecimiento=&punto=&estado=&q=&desde=&hasta=` | Listar con filtros (fechas AAAA-MM-DD) |
| POST | `/documentos` | Emitir factura |
| POST | `/documentos/notas-credito` | Emitir NC (ver 8.2) |
| GET | `/inutilizaciones` · `/inutilizaciones/:id/xml` | Rangos inutilizados; XML del evento y respuesta |
| GET | `/exportar/xml?desde=AAAA-MM-DD&hasta=AAAA-MM-DD` | ZIP con los XML del período (ver 6.7). Solo administradores |
| POST | `/inutilizaciones` | Inutilizar `{timbradoId` o `tipoDocumento + establecimiento + puntoExpedicion, desde, hasta, motivo}` (admin y API key) |
| GET | `/documentos/:id/acreditable` | Saldo e ítems disponibles para una NC |
| POST | `/documentos/remisiones` | Emitir NR |
| GET | `/documentos/:id` · `/:id/xml` · `/:id/kude?plantilla=` | Detalle, XML firmado, PDF |
| POST | `/documentos/:id/enviar` · `/:id/consultar` · `/:id/cancelar` | Operaciones con SIFEN |
| POST | `/documentos/:id/correo` | Envía el KuDE y el XML `{para?}` (sin `para`: al correo del cliente). Solo aprobados |
| POST | `/documentos/:id/regenerar` | Corregir y reenviar `{receptor?, enviar, fechaFuturaFactura?}` |
| GET | `/dashboard` | Datos de Inicio |

### 8.1 Factura por API: campos

| Campo | Obligatorio | Detalle |
|---|---|---|
| `items` | sí | 1 a 999 ítems. Cada uno: `productoId` o (`descripcion`, `precioUnitario` > 0, `tasaIva` 10/5/0), `cantidad`, opcionales `codigo`, `unidadMedida`, `descuentoUnitario`, `codigoBarras` (va en `dInfItem` y en el KuDE). Tabulaciones y saltos de línea en `descripcion` pasan a espacio |
| `receptor` o `clienteId` | no | Sin ninguno: consumidor final "Sin Nombre". Opcionales nuevos: `nombreFantasia` (`dNomFanRec`), `distritoCodigo` + `distritoDesc` (`cDisRec`) |
| `numero` | no | Número de la factura según el ERP (entero, ej. `1234`). Sin él, B-Factura asigna el siguiente |
| `establecimiento`, `puntoExpedicion` | no | Elige la caja, ej. `"001"` / `"005"` (alternativa a `timbradoId`). Sin ellos se usa el primer timbrado activo |
| `condicion` | no | 1 contado (por defecto), 2 crédito |
| `plazoDias`, `vencimiento` | con crédito | Plazo en días y/o vencimiento `AAAA-MM-DD` (si vienen los dos, deben coincidir). Alternativa: `plazoCredito` texto, ej. `"30 días"` (ver 6.1.1) |
| `pago` | no | Solo contado. `tipo`: 1 efectivo (por defecto), 2 cheque (`cheque: {numero, banco}`), 3 tarjeta de crédito, 4 de débito (`tarjeta: {denominacion: 1 Visa…99 Otra, forma: 1 POS / 2 pago electrónico / 9 otro, autorizacion?}`), 5 transferencia |
| `moneda`, `tipoCambio` | no | `PYG` (por defecto) o `USD` con tipo de cambio |
| `enviar` | no | `true` para enviar a SIFEN al emitir |
| `notificarMail` | no | `true`: al aprobarse, envía el KuDE y el XML a `receptor.email`. `false`: no enviar aunque la empresa tenga envío automático. Sin indicar: según la empresa. También en notas de crédito y remisiones |

**Numeración:** dos formas, por caja (timbrado + establecimiento + punto):
- **Con `numero` (numeración del ERP):** se usa tal cual en el número, el `dNumDoc` y el CDC.
  Tiene que estar dentro del rango del timbrado y no estar usado en esa caja. Si ya existe,
  responde **409** con el id, el estado y el CDC de la factura existente (útil si el ERP reintenta
  después de perder una respuesta: consultarla en vez de emitir otra). Se admiten saltos.
- **Sin `numero`:** B-Factura asigna el siguiente, correlativo y sin saltos.

El contador de la caja siempre queda en el mayor número usado, así una emisión sin número nunca
repite uno del ERP. Recomendado: en cada caja, usar **una sola** de las dos formas. La base de datos
impide dos documentos con el mismo número en la misma caja, aun si llegan a la vez.
En todos los casos la respuesta trae `numero`, `numeroCompleto` y `cdc`.

**Validaciones previas** (no consumen número): JSON vacío o sin ítems, ítems sin precio o con
precio cero, caja inexistente, cheque sin datos, número fuera del rango o ya usado.

**Precio unitario sin redondear.** Envíe el `precioUnitario` real, con todos sus decimales (hasta 8),
no el redondeado a 2. Ejemplo: 8 unidades a 3,135 USD = 25,08. Si el ERP manda 3,14, el total da 25,12 y
no coincide con el del ERP. B-Factura redondea solo los totales.

El **tipo de impuesto** (`iTImp`) no va en la factura: se configura por empresa (1 IVA o 5 IVA - Renta).

Ejemplo de factura por API:
```bash
curl -X POST http://SERVIDOR:4000/api/documentos \
  -H "X-API-Key: kh_..." -H "Content-Type: application/json" -d '{
  "receptor": {"contribuyente": true, "ruc": "80069563", "razonSocial": "TIPS S.A", "tipoOperacion": 1},
  "establecimiento": "001", "puntoExpedicion": "005", "numero": 1234,
  "pago": {"tipo": 3, "tarjeta": {"denominacion": 1}},
  "items": [{"descripcion": "Servicio", "cantidad": 1, "precioUnitario": 110000, "tasaIva": 10, "codigoBarras": "7840050000123"}],
  "enviar": true
}'
```

### 8.2 Nota de crédito por API

| Campo | Obligatorio | Detalle |
|---|---|---|
| `motivo` | sí | 1 Devolución y ajuste de precios, 2 Devolución, 3 Descuento, 4 Bonificación, 5 Crédito incobrable, 6 Recupero de costo, 7 Recupero de gasto, 8 Ajuste de precio |
| `documentoOrigenId` **o** `cdcAsociado` **o** `documentoImpreso` | uno solo | Factura que se acredita (ver 6.2) |
| `items` | según la forma | Con `documentoOrigenId`: opcional, `[{indice, cantidad, precioUnitario?}]` (sin ítems = factura completa). Con `cdcAsociado` o `documentoImpreso`: obligatorio y completo, como en la factura |
| `receptor` o `clienteId` | con `cdcAsociado` / `documentoImpreso` | Receptor identificado. Con `documentoOrigenId` se toma el de la factura |
| `moneda`, `tipoCambio` | no | Con `cdcAsociado` / `documentoImpreso`. Con `documentoOrigenId` se toman de la factura |
| `establecimiento`, `puntoExpedicion`, `numero` | no | Caja y número del ERP, como en la factura |
| `infoAdicional`, `enviar`, `notificarMail` | no | Como en la factura |

`documentoImpreso`: `{"timbrado": "15012345", "establecimiento": "001", "puntoExpedicion": "002", "numero": 4567, "fecha": "2025-12-20"}`.

Ejemplo: NC sobre una factura emitida con el sistema anterior (no está en B-Factura):
```json
{
  "cdcAsociado": "01800740351001081000150022026101511234567891",
  "motivo": 2,
  "establecimiento": "001", "puntoExpedicion": "005", "numero": 950,
  "receptor": {"contribuyente": false, "tipoOperacion": 4, "tipoDocIdentidad": 3, "numeroDocumento": "FZ123456",
               "razonSocial": "JOAO DA SILVA", "pais": "BRA", "direccion": "Rua 1"},
  "moneda": "USD", "tipoCambio": 7300,
  "items": [{"codigo": "7891", "descripcion": "PERFUME 100ML", "cantidad": 1, "precioUnitario": 45.5, "tasaIva": 10}],
  "enviar": true
}
```

---

## 9. Configuración (.env)

| Variable | Uso |
|---|---|
| `POSTGRES_PASSWORD` | Contraseña de la base (solo letras y números) |
| `JWT_SECRET` | Firma de sesiones |
| `MASTER_KEY` | 64 hex. Cifra certificados y CSC. **Respaldar aparte** |
| `SEED_ADMIN_EMAIL` / `SEED_ADMIN_PASSWORD` | Superadmin creado en el primer arranque |
| `SEED_DEMO` | `false` en el servidor |
| `APP_BIND` | `0.0.0.0` (LAN) o `127.0.0.1` (detrás de proxy HTTPS) |
| `APP_PORT` | Puerto en el servidor: 4000 pruebas, 4001 producción |
| `DB_DATA_DIR` | Carpeta de datos de PostgreSQL |
| `COMPOSE_PROJECT_NAME` | Nombre de los contenedores; distinto en cada instalación |
| `SIFEN_AMBIENTES` | `test` o `prod`: a qué SIFEN puede conectarse la instalación (por defecto `test`) |

Generar valores: `openssl rand -hex 32`.

---

## 10. Desarrollo

```bash
cp apps/api/.env.example apps/api/.env   # completar MASTER_KEY y JWT_SECRET
npm run setup                            # dependencias + SQLite + datos demo
npm run dev                              # API :4000 y panel :5173
npm test                                 # pruebas del núcleo SIFEN
npm run build                            # compila API y panel
```

---

## 11. Despliegue en el servidor (192.168.1.254)

Hay **dos instalaciones totalmente separadas** del mismo código en el servidor. Cada una tiene sus
contenedores, su red interna, su base de datos, su carpeta de datos y sus claves.

| | Pruebas | Producción |
|---|---|---|
| Panel | `http://192.168.1.254:4000` | `http://192.168.1.254:4001` |
| Carpeta del código y `.env` | `/opt/kuatiahub` | `/srv/containers/kuatiahub-prod/app` |
| Datos de PostgreSQL | `/srv/containers/kuatiahub/postgres` | `/srv/containers/kuatiahub-prod/postgres` |
| Contenedores | `kuatiahub-app-1`, `kuatiahub-db-1` | `kuatiahub-prod-app-1`, `kuatiahub-prod-db-1` |
| Red interna | `kuatiahub_interna` | `kuatiahub-prod_interna` |
| `SIFEN_AMBIENTES` | `test`: nunca se conecta a SIFEN real | `prod`: nunca se conecta a sifen-test |
| `JWT_SECRET`, `MASTER_KEY`, contraseña de la base | propias | propias, distintas |
| Etiqueta en el panel | INSTALACIÓN DE PRUEBAS (amarilla) | PRODUCCIÓN (roja) |

**Candado por instalación (`SIFEN_AMBIENTES`).** Es independiente del bloqueo de cada empresa:
- La instalación de pruebas rechaza cualquier conexión a producción, aunque el superadmin quite el bloqueo y elija Producción.
- La de producción rechaza sifen-test. Una empresa nueva no puede emitir hasta que el superadmin quite el bloqueo "Solo ambiente de pruebas" y elija **Producción** en los datos del emisor.
- Si la variable falta, se asume `test`.

**Credenciales iniciales de producción:** `/srv/containers/kuatiahub-prod/CREDENCIALES-INICIALES.txt`
(solo lo puede leer el usuario `mapy`). Cambie la contraseña en el panel al primer ingreso y borre el archivo.

**Actualizar.** Se hace en cada instalación por separado: primero en pruebas y, cuando esté revisado, en producción.
1. Respaldo de `.env`: `cp .env /tmp/<instalación>.env.bak`.
2. Copiar el código a la carpeta de esa instalación **sin** `node_modules`, `dist`, `.env` ni `*.db`.
3. Confirmar que el `.env` no cambió: `cmp .env /tmp/<instalación>.env.bak`.
4. En esa carpeta: `docker compose up -d --build app` y esperar a que el contenedor esté `healthy`.
5. Al arrancar se aplica el esquema (`prisma db push`) y el `seed`.

**Respaldo automático de producción.** Corre todos los días a las **02:00 hora de Paraguay**
(05:00 UTC, porque el servidor está en UTC) desde el crontab del usuario `mapy`.

| | |
|---|---|
| Script | `/srv/containers/kuatiahub-prod/respaldo.sh` |
| Destino | `/srv/containers/kuatiahub-prod/respaldos/` (solo lo puede leer `mapy`) |
| Qué guarda | `kuatiahub-prod_FECHA.sql.gz` (base completa) y `env_FECHA` (claves del `.env`) |
| Cuánto tiempo | Los últimos 30 días; los más viejos se borran solos |
| Registro | `respaldos/respaldo.log`: una línea `OK` o `ERROR` por día |
| Verificación | Antes de guardar, comprueba que el archivo esté completo |

Ver el estado y cambiar la programación:
```bash
tail /srv/containers/kuatiahub-prod/respaldos/respaldo.log   # últimos resultados
/srv/containers/kuatiahub-prod/respaldo.sh                     # respaldo manual ahora
crontab -l                                                     # ver la programación
```

Restaurar un respaldo (**reemplaza** los datos actuales de producción; detenga antes la app):
```bash
cd /srv/containers/kuatiahub-prod/app
docker compose stop app
gunzip -c ../respaldos/kuatiahub-prod_FECHA.sql.gz | docker compose exec -T db psql -U kuatiahub -d kuatiahub
docker compose start app
```
Si se reinstala desde cero, use el `env_FECHA` del mismo día como `.env`. Sin esa `MASTER_KEY`
no se pueden descifrar los certificados ni los CSC guardados.

> Los respaldos están en el **mismo disco** del servidor: protegen de errores y borrados, pero no
> de que falle el disco o el servidor. **Decisión (24/11/2026): los respaldos se mantienen en el mismo
> equipo**; no hay copia fuera del servidor. Si cambia, se puede agregar una copia diaria cifrada con GPG
> por rsync a otro equipo con SSH (ya instalado), a la nube (rclone), a un disco USB o a una carpeta de Windows. El respaldo incluye toda la base: documentos, historial de transmisiones, eventos e
> inutilizaciones con sus XML. Para entregar los XML de un período en un formato legible, use la
> exportación (6.7).

**Respaldo manual de la instalación de pruebas** (no está programado). Ejecutar en su carpeta:
```bash
docker compose exec -T db pg_dump -U kuatiahub kuatiahub > respaldo-$(date +%F).sql
```

> Las dos `app` están conectadas a la red `proxy` con el mismo nombre de servicio (`app`).
> Si más adelante se pone un proxy HTTPS, apúntelo a los nombres de contenedor
> (`kuatiahub-app-1` / `kuatiahub-prod-app-1`), no a `app`.

---

## 12. Paso a producción

Producción tiene su propia instalación (sección 11) y ya está en uso: la primera empresa emite
documentos reales desde el 24/11/2026. Los datos de prueba se quedan en la instalación de pruebas.
Use esta lista para cada empresa nueva.

Lista de control, en el panel de producción (`:4001`), marcada para la empresa 3479296-1:
- [ ] Ingresar con las credenciales iniciales, cambiar la contraseña y borrar `CREDENCIALES-INICIALES.txt` (confirmar que el archivo ya no esté).
- [x] Crear la empresa (Empresas) con los datos exactos del RUC.
- [x] RUC habilitado como facturador electrónico en Marangatu.
- [x] **Timbrado real** con sus establecimientos, puntos y rangos. Los de prueba, inactivos o en otra instalación.
- [x] **CSC real** con su ID. Los genéricos de pruebas (`ABCD…`, `EFGH…`) fallan en el lote con 2501.
- [x] Certificado vigente de una prestadora habilitada, a nombre del RUC.
- [x] Razón social y actividad principal iguales a las registradas en el RUC.
- [x] `JWT_SECRET`, `MASTER_KEY` y contraseña de la base propios de producción (ya generados).
- [x] Respaldo diario automático de la base y del `.env` de producción (02:00, 30 días).
- [x] Copia de los respaldos fuera del servidor: se decidió mantenerlos en el mismo equipo (ver 11).
- [ ] HTTPS si se accede fuera de la LAN.
- [x] Quitar el bloqueo de pruebas (superadmin), elegir **Producción** en los datos del emisor y guardar.

---

## 13. Limitaciones conocidas y pendientes

| Tema | Estado |
|---|---|
| Ambiente por documento/timbrado | No se guarda; resuelto con instalaciones separadas y `SIFEN_AMBIENTES` |
| Respaldos de producción | Diarios en el mismo servidor, por decisión del usuario: no protegen ante una falla del disco o del equipo |
| B2G (operaciones con el Estado) | No soportado (requiere `gCompPub`, datos de la contratación) |
| Departamento / ciudad | Se cargan como código SIFEN; no hay buscador de ciudades |
| Nota de débito, autofactura | No implementadas |
| Envío por lotes (asíncrono) | Implementado con un documento por lote (6.6.1). No agrupa varios documentos en un mismo lote |
| Envío del KuDE por correo | Implementado. Sin reintento automático si el servidor de correo falla: se reenvía desde Documentos |
| NC sobre factura externa o impresa en el panel | Solo por API; en el panel, solo sobre facturas de B-Factura |
| Monedas | PYG y USD, en el panel y por API |
| Consulta de RUC en el panel | Existe en la API; falta el botón en Clientes / Nueva factura |

---

## 14. Datos útiles del ambiente de pruebas

RUC que existen en la base de pruebas de SIFEN y sirven como receptores:

| Tipo | RUC |
|---|---|
| Empresas | 80069563-1 (TIPS S.A), 80016096-7 (RETAIL S.A.), 80002201-7, 80017437-2, 80026041-4, 80003400-7, 80000519-8, 80061439-9 |
| Personas físicas | 1234567-9, 3000000-9, 5000000-4, 1000002-0, 999999-0 |

QR de prueba: `https://ekuatia.set.gov.py/consultas-test/qr?…`. Consulta pública de pruebas:
`https://ekuatia.set.gov.py/consultas-test/`.
