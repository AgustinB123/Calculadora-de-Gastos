# Despliegue, seguridad y pruebas en celular

## 1. Orden de despliegue (importante)

1. **Migrar la base primero**, desde tu máquina con `DATABASE_URL` en `.env.local`/`.env`:
   `npm run db:migrate` (aplica `0003`: usuarios, sesiones, límites, presupuestos y `user_id` en cada tabla).
   Tus datos actuales **no se pierden**: pasan a un usuario "legacy" que **solo reclama la cuenta `agustinbrites@gmail.com`** (el primer registro de cualquier otro correo ya no los toca).
   Entre la migración y el deploy nuevo, el código viejo no puede sincronizar (falta `user_id`): los clientes
   reintentan solos con espera creciente y no se pierde nada, porque todo sigue en IndexedDB.
2. **Cargar variables en Vercel** (Settings → Environment Variables), tabla de abajo. **Borrá `ALLOWED_EMAILS`** si la tenías: el registro ahora es público y la variable se ignora.
3. **Desplegar** (push a `main`).
4. **Registrar PRIMERO `agustinbrites@gmail.com`**, antes de compartir la URL: esa cuenta reclama los datos previos y no tiene tope de gastos. Como el registro es público y no hay verificación de correo, quien registre ese correo antes que vos se queda con ambas cosas; por eso va primero.
5. **Verificar**: `https://TU-APP/api/health?db=1` → `{"ok":true,"db":"up",...}`.

## 2. Variables de entorno en Vercel

| Variable | Valor | Entornos | Notas |
|---|---|---|---|
| `DATABASE_URL` | URL **pooled** de Neon (`...-pooler...`, `sslmode=require`) | Production (y Preview con una *branch* de Neon aparte) | Marcar como *Sensitive*. No usar la misma base en Preview si probás cosas destructivas. |
| `AUTH_SECRET` | `openssl rand -base64 32` (≥ 32 caracteres) | Production, Preview | Sin él, en producción las cuentas responden 503 (falla cerrado). Si lo cambiás, las claves del limitador se reinician (las sesiones NO se invalidan: ver nota). |
| ~~`ALLOWED_EMAILS`~~ | — | — | **Ya no se usa: sacala de Vercel** (Production y Preview). El registro es abierto a cualquier correo válido. |
| ~~`SYNC_TOKEN`~~ | — | — | **Ya no se usa.** Si lo cargaste en Vercel, borralo. |

- `NODE_ENV=production` lo pone Vercel; activa cookie `__Host-` + `Secure` y Origin estricto.
- Runtime de Node: **22.x** (Project Settings → General → Node.js Version). El driver WebSocket de Neon lo necesita.
- Nunca subas `.env`; `.gitignore` ya lo excluye (solo `.env.example`, que lleva nombres sin valores).
- Después de pegar secretos en cualquier lado que no sea Vercel/`.env`, rotalos (Neon → Reset password).

## 3. Qué protege cada capa

| Riesgo | Control |
|---|---|
| Ver/modificar datos de otro usuario | `user_id` en todas las tablas, tomado **de la sesión** (nunca del cuerpo); verificación explícita de dueño de cada id; FKs y filtros por usuario; tests de aislamiento |
| Contraseñas robadas de la base | `scrypt` (N=2¹⁵, sal por usuario); sesiones guardadas como SHA-256 del token |
| Fuerza bruta | Límite por IP y por correo en Postgres (compartido entre instancias serverless); 429 + `Retry-After` |
| Enumeración de cuentas | Misma respuesta y mismo costo de cómputo para "correo inexistente" y "clave incorrecta" |
| CSRF | Cookie `SameSite=Lax` + `HttpOnly` + validación de `Origin` / `Sec-Fetch-Site` en todo POST |
| XSS / framing / exfiltración | CSP (`default-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy`, HSTS |
| Cuerpos gigantes / tipos raros | Tope real de bytes (no confía en `Content-Length`), `Content-Type: application/json` obligatorio |
| Registro público | Límite de 5 registros/hora por IP + cupo de 200 gastos activos por cuenta (abajo) |
| Reclamo de datos legacy | Solo `agustinbrites@gmail.com` (correo normalizado: minúsculas, sin espacios; los alias `+x` o con puntos NO cuentan) |
| Abuso de almacenamiento | Cupo en el servidor, dentro de la transacción de cada operación con bloqueo por usuario (`pg_advisory_xact_lock`): lotes concurrentes no lo superan |
| Mezcla de datos entre cuentas en un mismo celular | El dispositivo recuerda su dueño; otra cuenta no entra hasta borrar los datos locales |
| Abuso del sync | 240 lotes/minuto por usuario |

Limitaciones conocidas (decisiones, no olvidos):
- **CSP con `'unsafe-inline'`** en scripts/estilos: un nonce exigiría render dinámico y rompería el HTML cacheado offline. Es el compromiso para una PWA offline-first.
- **No hay recuperación de contraseña por correo** (no hay proveedor de correo configurado). Se resetea a mano (ver §6).
- **Cambiar `AUTH_SECRET` no cierra sesiones** (los tokens se guardan hasheados con SHA-256, sin secreto). Para cerrar todas: `delete from sessions;`.
- **No hay verificación de correo**: cualquiera puede registrarse con cualquier dirección (también con una ajena). Por eso el correo del propietario se registra primero (§1) y el cupo/permisos se deciden por ese correo.

### Cupo de gastos

- `agustinbrites@gmail.com`: sin límite. Cualquier otro correo: **200 gastos activos** (`deleted_at IS NULL`), constante `FREE_EXPENSE_LIMIT` en `src/domain/quota.ts`.
- Se controla en `POST /api/sync`, en la misma transacción de cada alta (o reactivación de un gasto borrado), tras tomar un lock por usuario. Editar o borrar nunca se rechaza; borrar libera cupo.
- Una alta rechazada responde `{status:"error", code:"quota_exceeded", error:"Límite de 200 gastos alcanzado…"}` y **no queda registrada**: se reintenta (Más → Reintentar errores) cuando liberes cupo.
- La app muestra el contador (`145 / 200 gastos` / `Sin límite`) arriba, y un aviso en "Agregar" cuando está lleno. El valor viene del servidor (`/api/auth/me` y cada respuesta de `/api/sync`).
- Cambiar el tope: editar la constante y desplegar (no hay migración). Ver el uso: `select u.email, count(*) from expenses e join users u on u.id=e.user_id where e.deleted_at is null group by 1;`

## 4. Lighthouse (build de producción local, Chrome 1260)

| | Performance | Accesibilidad | Best Practices | SEO |
|---|---|---|---|---|
| Móvil (4× CPU, 4G simulada) | 97 | 100 | 100 | 100 |
| Escritorio | 100 | 100 | 100 | 100 |

Móvil: FCP 0,8 s · LCP 2,6 s · TBT 0 ms · CLS 0. Las versiones recientes de Lighthouse ya no incluyen la categoría PWA:
la instalabilidad se verifica a mano (§5).

Repetir sobre tu URL de Vercel: `npx lighthouse https://TU-APP --only-categories=performance,accessibility,best-practices,seo --view`
(o DevTools → Lighthouse). Medir en una ventana de incógnito: las extensiones ensucian el resultado.

Hallazgos corregidos durante la auditoría: (a) Zod intentaba `new Function` y el CSP lo bloqueaba (ruido en el panel de
Issues) → se desactiva el JIT solo en el navegador; (b) `/api/auth/me` devolvía 401 para anónimos (error en consola) →
ahora 200 con `{user:null}`.

## 5. Checklist en celulares reales (HTTPS de Vercel)

Requisitos: la URL de producción (`https://...vercel.app`), cualquier correo (y `agustinbrites@gmail.com` para ver "Sin límite"). El service worker **solo** funciona sobre HTTPS (o `localhost`).

### Android (Chrome)
- [ ] Abrir la URL → ⋮ → **Instalar app** (o banner). Se instala con el ícono dorado y abre sin barra del navegador.
- [ ] Color de la barra de estado oscuro (`#15130e`) y splash correcto.
- [ ] Crear cuenta / iniciar sesión en **Más**; el encabezado pasa a 0 pendientes.
- [ ] **Modo avión**: abrir la app instalada (debe abrir), cargar 2 gastos (uno en USD con cotización), ver que suman pendientes.
- [ ] Desactivar modo avión: en ≤ 30 s los pendientes bajan a 0 sin tocar nada.
- [ ] Teclado numérico en monto y cotización; no entran letras.
- [ ] Cerrar la app desde recientes y reabrirla sin red: abre y conserva los gastos.
- [ ] Chrome → `chrome://inspect` (con USB) → Application → Service Workers / Manifest sin advertencias.

### iOS (Safari 16.4+)
- [ ] Abrir en **Safari** (no en el navegador embebido de otra app) → Compartir → **Agregar a pantalla de inicio**.
- [ ] Abrir desde el ícono: modo standalone, sin barras de Safari.
- [ ] Iniciar sesión **dentro** de la app instalada (en iOS el almacenamiento de la app instalada es independiente del de Safari: es normal tener que iniciar sesión de nuevo).
- [ ] Modo avión: cargar gastos, reabrir la app (debe abrir sin red), volver la red y verificar 0 pendientes.
- [ ] Ojo: iOS puede borrar IndexedDB de sitios que no se usan en ~7 días *si no están instalados*; instalada en pantalla de inicio no aplica. Por eso conviene el respaldo JSON periódico (**Más → Descargar respaldo**).
- [ ] Rotar el teléfono y usar fuente grande (Ajustes → Pantalla): sin textos cortados.
- [ ] Prueba cruzada: crear un gasto en Android y verificar en la base/otro dispositivo que quedó bajo la misma cuenta. *(Importar al otro dispositivo requiere el respaldo JSON: todavía no hay descarga automática desde el servidor.)*

### En ambos
- [ ] Segunda cuenta en el mismo celular: debe rechazarse con el aviso de "datos de otra cuenta" hasta usar **Cerrar sesión y borrar datos de este dispositivo**.
- [ ] 7 intentos de login con clave mala: mensaje de "demasiados intentos".
- [ ] `https://TU-APP/api/health?db=1` → `ok:true`.
- [ ] Vercel → Logs: sin errores `[sync]` ni `[auth]` tras las pruebas.

## 6. Operación

Resetear la contraseña de una persona (sin proveedor de correo), desde tu máquina con la base de producción:

1. Generar el hash con Node (mismo formato y parámetros que la app):
   `node -e "const c=require('crypto');const s=c.randomBytes(16);c.scrypt(process.argv[1].normalize('NFKC'),s,64,{N:32768,r:8,p:1,maxmem:134217728},(e,h)=>console.log(['scrypt',32768,8,1,s.toString('base64'),h.toString('base64')].join('\$')))" 'NUEVA-CLAVE-LARGA'`
2. En el SQL editor de Neon: `update users set password_hash = '<hash>' where email = 'persona@correo.com'; delete from sessions where user_id = (select id from users where email = 'persona@correo.com');`
