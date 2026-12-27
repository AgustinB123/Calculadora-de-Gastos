# Plan Maestro: Calculadora de Gastos Personales Multimoneda (PWA Offline-First)

> **Estado:** Hecho: setup PWA, esquema + motor FX, UI y CRUD offline, `/api/sync` + worker de cola, dashboard/filtros/presupuestos/respaldo · siguiente: auth, seguridad y pruebas en celular  
> **Infraestructura:** Vercel + Neon (Postgres Serverless) — *Sin Supabase*

---

## 1. Visión General y Requisitos Core

Aplicación Web Progresiva (PWA) instalable en el celular, diseñada con enfoque **Offline-First** y sincronización en la nube cuando hay conectividad.

### Requisitos funcionales base
1. **Instalable y 100% usable offline:** Funcionamiento completo sin internet mediante almacenamiento local y cola de sincronización automática/manual con estados claros (`pending`, `synced`, `error`).
2. **Registro de gastos multimoneda:** Soporte para monedas como `ARS`, `USD`, `BRL`, `PYG` (extensible), registrando monto original, cotización del momento, descripción de qué se compró, categoría, subcategoría/detalle y alta dinámica de nuevas categorías.
3. **Memoria de cotización + Snapshot histórico:**
   - Al seleccionar una moneda, autocompletar por defecto la última cotización utilizada para esa moneda.
   - Permitir editarla manualmente en el momento (ej. pasar de `1670` a `1671`).
   - Guardar esa cotización como *snapshot* inmutable dentro del gasto para que futuras variaciones no alteren registros históricos.
4. **Historial completo:** Listado, búsqueda, filtros (por fecha, moneda, categoría), edición y eliminación de gastos con recálculo automático de totales y re-encolado de sincronización.
5. **Conversor cruzado de monedas:** Ingresar un monto en cualquier moneda (ej. `50 BRL`) y visualizar su equivalencia automática en `ARS`, `USD`, `PYG`, etc., usando la última cotización guardada o una tasa editada al vuelo.

---

## 2. Mejoras Funcionales Propuestas (Valor Agregado)

* **Presupuesto mensual y alertas suaves:** Límite configurable en moneda base (`ARS`) o por categoría, con barra de progreso y alertas visuales al 80% y 100%.
* **Modo viaje / contexto:** Agrupación de gastos por viaje o período sin perder el historial global.
* **Etiquetas y medio de pago:** Campos rápidos para `efectivo`, `tarjeta`, `transferencia`, `QR` (ideal para viajes y cambios informales).
* **Exportación y respaldo local:** Descarga en `CSV` y `JSON` + backup/restore manual directamente desde el dispositivo.
* **Entrada rápida tipo calculadora:** Teclado numérico optimizado para móvil y acción de *"Duplicar último gasto"* para compras recurrentes.
* **Multi-dispositivo con autenticación (v1.1):** Inicio de sesión simple (Magic Link / OAuth) para aislar los datos por usuario y sincronizar entre celular y computadora.

---

## 3. Arquitectura Recomendada (Offline-First)

### Flujo de datos
```text
[UI Mobile / PWA]
       │
       ▼ (lectura/escritura inmediata)
[IndexedDB (Dexie.js)] ──► [Sync Queue (outbox)]
                                 │
                        (cuando hay conexión)
                                 ▼
                    [Vercel API Route /api/sync]
                                 │
                                 ▼
                    [Neon Postgres (Drizzle ORM)]
```

### Principios de diseño
* **Local-First como fuente de verdad en el dispositivo:** Ninguna operación de lectura o escritura bloquea la interfaz esperando respuesta de red.
* **Modelo de cotizaciones (Snapshot + Memoria):**
  * Almacén `fx_rates`: guarda la última cotización conocida respecto a la moneda base (ej. `1 USD = 1670 ARS`, `1 BRL = 290 ARS`, `1 PYG = 0.22 ARS`).
  * Entidad `expenses`: guarda `currency`, `amount`, `fx_to_base_snapshot`, `base_amount_snapshot` y `updated_at`.
  * **Conversor cruzado:** Utiliza la moneda base (`ARS`) como pivote (`Moneda A -> ARS -> Moneda B`), permitiendo modificar tasas temporalmente sin sobrescribir `fx_rates` a menos que el usuario confirme actualizar la cotización por defecto.
* **Cola de sincronización (`sync_queue`):**
  * Cada creación, edición o borrado lógico (`deleted_at`) registra una operación idempotente (`op_id`, `entity_id`, `operation`, `payload`, `sync_status`, `retry_count`).
  * Resolución de conflictos mediante **Last-Write-Wins (LWW)** basado en `updated_at` y *soft-deletes* para evitar resurrección de registros eliminados offline.
* **Seguridad:** HTTPS obligatorio, validación estricta de esquemas en servidor con `Zod`, autenticación por sesión/token en endpoints de sincronización y credenciales de base de datos aisladas en variables de entorno del servidor.

---

## 4. Stack Tecnológico (Vercel + Sin Supabase)

| Capa | Tecnología | Justificación |
| :--- | :--- | :--- |
| **Framework Fullstack** | **Next.js (App Router)** | Unifica frontend PWA y API Routes serverless en un solo deploy en Vercel. |
| **Almacenamiento Local** | **IndexedDB + Dexie.js** | Persistencia robusta en navegador móvil, consultas rápidas y soporte offline real. |
| **PWA / Offline** | **Web App Manifest + Service Worker** | Instalable en Android/iOS y cacheo de assets para apertura sin red. |
| **Base de Datos Cloud** | **Neon (Postgres Serverless)** | Compatible con Vercel, modelo relacional estricto, escala a cero y tier gratuito. |
| **ORM & Migraciones** | **Drizzle ORM** | Ligero, rápido en entornos serverless y tipado de extremo a extremo con TypeScript. |
| **Validación & UI** | **TypeScript + Zod + Tailwind CSS** | Seguridad de tipos en snapshots financieros e interfaz mobile-first rápida. |

### Análisis breve de la base de datos elegida (Neon)
* **Pros:** SQL relacional maduro (integridad entre categorías, subcategorías y snapshots), branching de bases de datos para testing, excelente integración con Vercel y Drizzle.
* **Contras:** Posible latencia de *cold-start* tras períodos de inactividad en plan gratuito (mitigado en la UX porque el usuario opera contra IndexedDB y la sync corre en segundo plano).

---

## 5. Checklist de Cuentas y Configuración Inicial

- [ ] **Repositorio:** Crear repositorio privado `gastos-pwa` en GitHub o GitLab.
- [ ] **Hosting:** Crear cuenta en [Vercel](https://vercel.com), importar el repositorio y configurar rama `main` para producción.
- [ ] **Base de Datos:** Crear cuenta en [Neon](https://neon.tech), crear proyecto `gastos-prod` y obtener `DATABASE_URL`.
- [ ] **Variables de Entorno (Vercel y `.env.local`):**
  - `DATABASE_URL` (cadena de conexión de Neon)
  - `AUTH_SECRET` (secreto aleatorio para sesiones cuando se active auth)
- [ ] **Estructura base del proyecto:**
  ```text
  ├── public/
  │   ├── icons/              # Iconos PWA (192x192, 512x512)
  │   ├── manifest.json       # Configuración de instalación móvil
  │   └── sw.js               # Service Worker
  ├── src/
  │   ├── app/                # Páginas, layouts y API (/api/sync, /api/health)
  │   ├── db/                 # Esquema Drizzle, conexión Neon y migraciones
  │   ├── domain/             # Reglas de negocio, snapshots FX y conversor cruzado
  │   ├── offline/            # Dexie DB, sync_queue y motor de sincronización
  │   └── components/         # Componentes UI mobile-first
  ├── plan.md                 # Este documento
  └── package.json
  ```

---

## 6. Roadmap de Desarrollo (Prompt por Prompt)

| Fase | Prompt | Alcance Técnico | Criterio de Aceptación |
| :--- | :--- | :--- | :--- |
| **1 ✅** | **Prompt 2** | Inicialización de Next.js + TypeScript + Tailwind + configuración PWA (`manifest.json`, iconos, SW básico) y conexión inicial a Vercel/Neon. | La app compila, despliega en Vercel y el navegador la reconoce como PWA instalable. |
| **2 ✅** | **Prompt 3** | Definición del modelo de datos en Drizzle (Neon) y Dexie (IndexedDB): `expenses`, `categories`, `subcategories`, `fx_rates`, `sync_queue`. | Tablas creadas en Neon y stores locales funcionales con tipos compartidos. |
| **3 ✅** | **Prompt 4** | Motor financiero (`src/domain`): memoria de última cotización, generación de snapshots históricos y calculadora de conversión cruzada (`ARS/USD/BRL/PYG`). | Pruebas unitarias/manuales validadas (ej. `200 USD @ 1670`, cambio a `1671`, `50 BRL` convertido a todas las monedas). |
| **4 ✅** | **Prompt 5** | UI Mobile-First y CRUD Offline-First: alta rápida de gastos, gestión de categorías/subcategorías, edición y borrado lógico en IndexedDB. | Cargar, editar y eliminar gastos en modo avión con persistencia tras cerrar la app. |
| **5 ✅** | **Prompt 6** | Motor de sincronización (`sync_queue` + `/api/sync`): envío por lotes, idempotencia, reintentos, resolución LWW e indicadores visuales de estado. | Gastos cargados offline se sincronizan automáticamente al volver internet sin duplicarse. |
| **6 ✅** | **Prompt 7** | Dashboard, historial con filtros avanzados, presupuestos mensuales y exportación de respaldo en `CSV` y `JSON`. | Totales consistentes por moneda y en moneda base; descarga de archivos funcional en móvil. |
| **7** | **Prompt 8** | Autenticación (multi-dispositivo), endurecimiento de seguridad, auditoría PWA Lighthouse y pruebas finales en Android/iOS. | App instalada en pantalla de inicio del celular, probada offline/online en entorno real. |
---

## 7. Estrategia PWA / Service Worker (Fase 1)

- `public/sw.js` escrito a mano (sin dependencias), registrado solo en producción (`ServiceWorkerRegister`).
- **No intercepta** `/api/*`, métodos distintos de GET ni orígenes externos → `/api/health` y `/api/sync` siempre van a red.
- Navegaciones: *network-first* con fallback a la última copia cacheada o `/`.
- `/_next/static`, `/icons`, `manifest`: *cache-first*.
- Invalidación: subir `CACHE_VERSION` en `sw.js`. `next.config.ts` sirve `/sw.js` con `no-cache`.
- Limitación conocida: solo se cachean las rutas que el usuario visitó online al menos una vez; se revisa en la Fase 4 al sumar más pantallas.

## 8. Cómo probar lo que depende de Neon / Vercel

- Local: copiar `.env.example` → `.env.local`, completar `DATABASE_URL`, `npm run dev`, abrir `/api/health?db=1` → `{"ok":true,"db":"up"}`.
- Vercel: cargar `DATABASE_URL` en Settings → Environment Variables (Production/Preview) y redeploy; probar `https://<app>.vercel.app/api/health?db=1`.
- Migraciones (desde la Fase 2): `npm run db:generate` y `npm run db:migrate`.

## 9. Sincronización (`POST /api/sync`)

- **Protocolo** (`src/sync/protocol.ts`, Zod): lotes de hasta 50 operaciones `{opId, entity, entityId, operation, payload, createdAt}`. El sobre se valida aparte de cada operación: una inválida no bloquea al resto. Respuesta: un resultado por operación (`applied | stale | duplicate | merged | error`).
- **Idempotencia:** cada `op_id` se registra en `sync_queue` (servidor) dentro de la misma transacción que su efecto. Reenviar devuelve `duplicate`.
- **Orden:** categoría → subcategoría → cotización → gasto, y cronológico dentro de cada entidad. Una transacción por operación (Pool WebSocket de Neon; el driver HTTP no soporta transacciones).
- **Conflictos:** Last-Write-Wins por `updated_at` (solo gana la estrictamente más nueva); ante empate exacto un borrado gana a una fila viva, así un alta vieja no resucita un gasto borrado.
- **Fusión por nombre:** categorías (y detalles dentro de su categoría) con el mismo nombre normalizado (`lower`) se fusionan; el id descartado queda en `entity_aliases` y el servidor remapea las referencias entrantes. El dispositivo conserva sus ids locales (no hay *pull* todavía).
- **Timestamps:** `src/sync/timestamps.ts` acepta ISO y formato Postgres (`2026-01-01 00:00:00+00`) y devuelve siempre ISO UTC.
- **Errores:** de negocio o de integridad → `error` permanente de esa operación (el usuario puede reintentar desde la pestaña Sync). Caída de red/DB → 5xx y el cliente reintenta con backoff (2 s, 4 s, 8 s … tope 5 min; a los 8 intentos pasa a `error`). 401/503 no consumen reintentos.
- **Cliente:** `src/offline/sync-engine.ts` (lotes, estados `pending → synced | error`) y `sync-worker.ts` (al abrir, al volver la conexión, al volver a la pestaña, cada 30 s y 1,5 s después de cada cambio; un único ciclo por vez con Web Locks).
- **Autorización interina:** `SYNC_TOKEN` (Bearer). En producción sin token el endpoint responde 503 (falla cerrado). Se reemplaza por auth con usuarios en la fase final.

### Probar contra Neon (sin pegar credenciales en ningún chat)

1. `.env.local` con `DATABASE_URL` (URL directa de Neon) y `SYNC_TOKEN` (`openssl rand -base64 32`).
2. `npm run db:migrate` (aplica 0000, 0001 y 0002).
3. `npm run build && npm start` → abrir `http://localhost:3000/api/health?db=1` → `{"ok":true,"db":"up"}`.
4. Pestaña **Sync** → pegar el token → **Guardar token**.
5. Modo avión: cargar gastos (suben los "pendientes") → desactivar modo avión → deben pasar a 0 solos.
6. Verificar en la consola SQL de Neon: `select count(*) from expenses;` y `select entity, operation, count(*) from sync_queue group by 1,2;`.
7. En Vercel: cargar `DATABASE_URL` y `SYNC_TOKEN` en Environment Variables y redeployar. Usar Node 22+.

### Diagnóstico de problemas de sync

- `GET /api/health?db=1` informa `db` (conexión) y `schema` (migraciones). Si `schema.ok` es `false`, ejecutar `npm run db:migrate` (lee `.env.local` y luego `.env`).
- `/api/sync` responde 500 con `{error:"server_error", kind, hint}`; `kind` es `schema_outdated`, `db_unreachable` o `unknown`. En desarrollo agrega `detail {code, message}`; en producción el detalle real solo va al log del servidor (Vercel → Logs, prefijo `[sync]`).
- La pestaña **Sync** muestra el `hint` del servidor.

## 10. Dashboard, filtros, presupuestos y respaldo (Fase 5)

- **Reportes** (`src/domain/reports.ts`): suman únicamente los snapshots guardados en cada gasto (`baseAmountSnapshot`); no reciben cotizaciones, por lo que cambiar la tasa de hoy no altera el pasado. Los meses y rangos usan **hora local** del usuario.
- **Historial**: búsqueda (sin tildes ni mayúsculas, en descripción/categoría/detalle), rango de fechas, moneda, categoría y detalle; los totales y el CSV respetan los filtros activos.
- **Presupuestos**: límite mensual recurrente en ARS, global o por categoría. Alerta amarilla ≥ 80 % y roja ≥ 100 % en todas las pestañas. Tabla Dexie `budgets` (migración de IndexedDB v1 → v2 que conserva los datos). **Son locales al dispositivo** (no pasan por `sync_queue`); sí viajan en el respaldo.
- **CSV**: UTF-8 con BOM; fecha local, monto, cotización congelada y monto en ARS; las celdas de texto que empiezan con `= + - @` se neutralizan (CSV injection).
- **Respaldo JSON** (`src/offline/backup.ts`): incluye todo, también borrados lógicos y presupuestos. **Restaurar fusiona, nunca reemplaza**: Last-Write-Wins por `updatedAt` fila a fila (restaurar dos veces no cambia nada), categorías/detalles con el mismo nombre se unen y se remapean las referencias, vista previa antes de aplicar, validación estricta (Zod + snapshots + referencias) y escritura en una sola transacción (todo o nada). Lo restaurado se encola en `sync_queue` (padres antes que hijos) para que el servidor converja.

## 11. Pulido de Fase 5: validación, fecha/hora y dirección de arte

- **Montos y cotizaciones:** `DecimalInput` (teclado decimal + `sanitizeDecimalInput` en cada cambio: solo dígitos y un separador; también al pegar). `parseDecimal` es estricto (sin espacios internos, signos ni notación científica). Los límites (`MAX_AMOUNT`, `MAX_BASE_AMOUNT`, `MIN_RATE`, `MAX_RATE`) viven en `domain/currency.ts` y los comparten formulario, repositorio y protocolo de sync, para que nada que pase el formulario sea rechazado luego por Postgres (`numeric(20,8)`).
- **Fecha y hora:** al crear se captura `new Date()` en el momento de guardar (hay un "Cambiar" opcional para cargar compras pasadas); al editar siempre se puede modificar. Se guarda como ISO UTC en `spentAt` (sin cambios de esquema ni de sync). El CSV agrega la columna `hora`.
- **Snapshot legible:** `Tasa: 1.670 ARS/USD → 334.000,00 ARS`.
- **Arte:** tokens de color en `globals.css` (`@theme`), contraste verificado (mínimo 6,9:1 en texto), nubes y grano de papel de fondo, marco de cuaderno punteado, brillos, hoja que se mece, transiciones de pestaña, aparición escalonada, check que se dibuja al guardar e indicador de sincronización. Todo se desactiva con `prefers-reduced-motion`.

## 12. Fase final: cuentas, aislamiento, seguridad y auditoría

- **Auth propia, sin servicios externos**: correo + contraseña (`scrypt`), sesión en Postgres (cookie `HttpOnly`/`SameSite=Lax`/`Secure`/`__Host-`), registro abierto (cupo de 200 gastos por cuenta; sin tope para el propietario). Reemplaza al `SYNC_TOKEN` interino.
- **Aislamiento**: `user_id NOT NULL` en todas las tablas (migración `0003`; los datos previos pasan a un usuario *legacy* que reclama el primer registro). El servidor toma el usuario de la sesión, nunca del cuerpo.
- **Presupuestos sincronizados** (entidad `budget`, LWW, tombstone). Decisión: sí conviene, pero el valor completo (verlos en otro dispositivo) requiere una descarga servidor→cliente (*pull*) que **todavía no existe** para ningún dato; hoy se sube y se respalda.
- **Seguridad**: Origin/Sec-Fetch-Site, límite de intentos y de sync en Postgres, CSP + cabeceras, tope real de cuerpo, `/api/health` sin detalle de esquema en producción.
- **Auditoría**: Lighthouse móvil 97/100/100/100, escritorio 100×4. Checklist de celulares y operación en `docs/despliegue-y-pruebas.md`.
- **Pendiente / siguiente paso natural**: *pull* (`GET /api/sync?since=`) para multi-dispositivo real, y recuperación de contraseña por correo si se agrega un proveedor.
