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
- Nunca subas archivos `.env` ni credenciales al repositorio.
