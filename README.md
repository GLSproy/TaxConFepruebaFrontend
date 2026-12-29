# Tax Con Fe — Frontend

Interfaz web oficial de **Tax Con Fe** (React + Vite + TypeScript + Auth0), desplegada en Vercel.

## Requisitos
- Node.js 20+
- npm 10+

## Inicio rápido
1. Copia `.env.example` a `.env` y completa las credenciales proporcionadas por el líder de proyecto.
2. Instala dependencias y levanta el servidor local:

```bash
npm install
npm run dev
```

3. Verifica build de producción antes de abrir un Pull Request:

```bash
npm run build
```

## Flujo de trabajo en GitHub
- La rama `main` está protegida y despliega automáticamente en Vercel.
- Crea ramas con el prefijo `ui-qa/paula-<feature>` o `feat/<nombre>-<feature>` y abre Pull Request hacia `main`.
- Nunca subas archivos `.env` ni credenciales al repositorio (`.env.local` está ignorado por `.gitignore`).

## Autenticación RS256 / JWKS y renovación de tokens
- Configura `VITE_AUTH0_AUDIENCE` para que Auth0 emita un **access token JWT RS256** con `kid`; el backend valida la firma contra `https://<VITE_AUTH0_DOMAIN>/.well-known/jwks.json` y debe refrescar el JWKS cuando roten claves o aparezca un `kid` desconocido.
- El frontend usa `useRefreshTokens`, `useRefreshTokensFallback`, caché en memoria y `leeway: 60`, además de renovación proactiva antes del `exp`, dedupe de refrescos concurrentes y reintento ante `401`/errores de JWKS **sin cerrar la sesión**. Si la renovación silenciosa requiere interacción, se muestra un aviso recuperable en la interfaz.
- Si no hay `VITE_AUTH0_AUDIENCE`, el token es opaco y no se envía cabecera `Authorization` (salvo `VITE_API_USE_BEARER=true`).

## Monitoreo de backend (cold-start)
- `/health` (GET): se prueba `${origin}/health` y `${VITE_API_BASE_URL}/health`, con timeout de 8 s (ajustado tras medir un cold-start de ~4,8 s), hasta 2 reintentos y backoff con jitter.
- `/warmup` (POST): se prueba `${VITE_API_BASE_URL}/consultations/warmup` y `${VITE_API_BASE_URL}/warmup`, con timeout de 10 s, hasta 2 reintentos y dedupe de llamadas concurrentes.
- El monitoreo arranca al cargar la app, se repite cada 3,5 min con la pestaña visible y se reactiva al volver tras inactividad; los logs usan el prefijo `[TaxConFe][health|warmup|monitor|client|auth]` y jamás imprimen tokens.
- `vercel.json` solo contiene el rewrite SPA hacia `/index.html`; las variables de entorno se configuran en Vercel y no se versionan.
