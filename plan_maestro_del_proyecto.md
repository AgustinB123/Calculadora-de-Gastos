# Plan Maestro: Calculadora de Gastos Personales Multimoneda (PWA Offline-First)

> **Estado:** Fase de planificación  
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
| **1** | **Prompt 2** | Inicialización de Next.js + TypeScript + Tailwind + configuración PWA (`manifest.json`, iconos, SW básico) y conexión inicial a Vercel/Neon. | La app compila, despliega en Vercel y el navegador la reconoce como PWA instalable. |
| **2** | **Prompt 3** | Definición del modelo de datos en Drizzle (Neon) y Dexie (IndexedDB): `expenses`, `categories`, `subcategories`, `fx_rates`, `sync_queue`. | Tablas creadas en Neon y stores locales funcionales con tipos compartidos. |
| **3** | **Prompt 4** | Motor financiero (`src/domain`): memoria de última cotización, generación de snapshots históricos y calculadora de conversión cruzada (`ARS/USD/BRL/PYG`). | Pruebas unitarias/manuales validadas (ej. `200 USD @ 1670`, cambio a `1671`, `50 BRL` convertido a todas las monedas). |
| **4** | **Prompt 5** | UI Mobile-First y CRUD Offline-First: alta rápida de gastos, gestión de categorías/subcategorías, edición y borrado lógico en IndexedDB. | Cargar, editar y eliminar gastos en modo avión con persistencia tras cerrar la app. |
| **5** | **Prompt 6** | Motor de sincronización (`sync_queue` + `/api/sync`): envío por lotes, idempotencia, reintentos, resolución LWW e indicadores visuales de estado. | Gastos cargados offline se sincronizan automáticamente al volver internet sin duplicarse. |
| **6** | **Prompt 7** | Dashboard, historial con filtros avanzados, presupuestos mensuales y exportación de respaldo en `CSV` y `JSON`. | Totales consistentes por moneda y en moneda base; descarga de archivos funcional en móvil. |
| **7** | **Prompt 8** | Autenticación (multi-dispositivo), endurecimiento de seguridad, auditoría PWA Lighthouse y pruebas finales en Android/iOS. | App instalada en pantalla de inicio del celular, probada offline/online en entorno real. |