interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly VITE_API_BASE_URL?: string;
  readonly VITE_AUTH0_DOMAIN?: string;
  readonly VITE_AUTH0_CLIENT_ID?: string;
  readonly VITE_AUTH0_AUDIENCE?: string;
  readonly VITE_SUPERADMIN_EMAILS?: string;
  readonly VITE_INGESTION_EMAILS?: string;
  /** Opcional: adjuntar Bearer incluso si el token no es un JWT RS256. */
  readonly VITE_API_USE_BEARER?: string;
  /** Activa la lectura de /calendar/events y /calendar/reminders desde la API oficial. */
  readonly VITE_CALENDAR_API_ENABLED?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
