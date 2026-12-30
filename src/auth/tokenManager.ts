import { delay, logApi } from "../api/http";

export interface JwtHeader {
  alg?: string;
  kid?: string;
  typ?: string;
}

export interface JwtClaims {
  exp?: number;
  iat?: number;
  iss?: string;
  aud?: string | string[];
  sub?: string;
}

export type TokenErrorKind = "auth_required" | "transient" | "unknown";

export interface TokenErrorInfo {
  kind: TokenErrorKind;
  code?: string;
  message: string;
}

export interface TokenProvider {
  /** Obtiene el token desde el SDK de Auth0 (caché o renovación silenciosa). */
  getToken(options?: { forceRefresh?: boolean }): Promise<string | null>;
  /** Se invoca cuando la renovación silenciosa requiere interacción del usuario. */
  onRenewalFailed?(info: TokenErrorInfo): void;
}

const AUTH0_DOMAIN = (import.meta.env.VITE_AUTH0_DOMAIN ?? "").trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
const FORCE_BEARER = import.meta.env.VITE_API_USE_BEARER === "true";

/** Margen para renovar antes de que el access token expire (coincide con el leeway del SDK). */
export const JWT_REFRESH_MARGIN_SECONDS = 60;
const MIN_RENEWAL_DELAY_MS = 15_000;
const MAX_RENEWAL_DELAY_MS = 15 * 60_000;

let activeProvider: TokenProvider | null = null;
let inFlightRefresh: Promise<string | null> | null = null;

function decodeBase64Url(segment: string): Record<string, unknown> | null {
  try {
    const padded = segment.replace(/-/g, "+").replace(/_/g, "/");
    const base64 = padded.padEnd(padded.length + ((4 - (padded.length % 4)) % 4), "=");
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const json = new TextDecoder().decode(bytes);
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Decodifica un JWT sin verificar su firma. Sirve únicamente para planificar renovaciones
 * y diagnosticar rotación de claves; la validación RS256/JWKS corresponde al backend.
 */
export function decodeJwt(token: string | null | undefined): { header: JwtHeader; claims: JwtClaims } | null {
  if (!token) {
    return null;
  }
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const header = decodeBase64Url(parts[0]);
  const claims = decodeBase64Url(parts[1]);
  if (!header || !claims) {
    return null;
  }
  return { header: header as JwtHeader, claims: claims as JwtClaims };
}

/** Un access token RS256 válido para validación JWKS en backend incluye `alg` y `kid`. */
export function isRs256Jwt(token: string | null | undefined): boolean {
  const decoded = decodeJwt(token);
  return decoded?.header.alg === "RS256" && typeof decoded.header.kid === "string" && decoded.header.kid.length > 0;
}

export function secondsUntilExpiry(token: string | null | undefined): number | null {
  const exp = decodeJwt(token)?.claims.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp)) {
    return null;
  }
  return Math.floor(exp - Date.now() / 1000);
}

/** URL de JWKS del tenant; el backend debe refrescarla al detectar un `kid` desconocido. */
export function getJwksUrl(): string | null {
  return AUTH0_DOMAIN ? `https://${AUTH0_DOMAIN}/.well-known/jwks.json` : null;
}

export function normalizeTokenError(error: unknown): TokenErrorInfo {
  const rawCode =
    typeof error === "object" && error !== null && "error" in error && typeof (error as { error?: unknown }).error === "string"
      ? (error as { error: string }).error
      : undefined;
  const message = error instanceof Error ? error.message : String(error ?? "Error desconocido");
  const normalized = `${rawCode ?? ""} ${message}`.toLowerCase();

  if (
    /login_required|missing_refresh_token|invalid_grant|consent_required|access_denied|mfa_required/.test(
      normalized
    )
  ) {
    return { kind: "auth_required", code: rawCode, message };
  }
  if (
    /timeout|network|failed to fetch|load failed|temporarily_unavailable|server_error|too_many_requests|429|503/.test(
      normalized
    )
  ) {
    return { kind: "transient", code: rawCode, message };
  }
  return { kind: "unknown", code: rawCode, message };
}

export function registerTokenProvider(provider: TokenProvider | null): void {
  activeProvider = provider;
  inFlightRefresh = null;
}

/** Evita adjuntar Bearer a tokens opacos cuando no hay audience RS256 configurada. */
export function shouldAttachBearer(token: string | null | undefined): boolean {
  if (!token) {
    return false;
  }
  return FORCE_BEARER || isRs256Jwt(token);
}

async function renewWithRetry(provider: TokenProvider): Promise<string | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const token = await provider.getToken({ forceRefresh: true });
      if (token) {
        const remaining = secondsUntilExpiry(token);
        logApi("auth", "debug", "Access token renovado silenciosamente (RS256/JWKS listo)", {
          jwks: getJwksUrl(),
          expiresInSeconds: remaining
        });
        return token;
      }
    } catch (error) {
      const info = normalizeTokenError(error);
      if (info.kind === "transient" && attempt === 0) {
        logApi("auth", "warn", "Renovación silenciosa falló por error transitorio; reintentando", {
          code: info.code,
          attempt: attempt + 1
        });
        await delay(500);
        continue;
      }
      if (info.kind === "auth_required") {
        logApi("auth", "warn", "La renovación silenciosa requiere reautenticación; se mantiene la sesión local", {
          code: info.code
        });
        provider.onRenewalFailed?.(info);
      } else {
        logApi("auth", "error", "No se pudo renovar el access token", { code: info.code, reason: info.message });
      }
      return null;
    }
  }
  return null;
}

export async function getAccessToken(options: { forceRefresh?: boolean } = {}): Promise<string | null> {
  const provider = activeProvider;
  if (!provider) {
    return null;
  }

  if (options.forceRefresh) {
    if (!inFlightRefresh) {
      inFlightRefresh = renewWithRetry(provider).finally(() => {
        inFlightRefresh = null;
      });
    }
    return inFlightRefresh;
  }

  try {
    const token = await provider.getToken({ forceRefresh: false });
    if (!token) {
      return null;
    }
    const remaining = secondsUntilExpiry(token);
    if (remaining !== null && remaining <= JWT_REFRESH_MARGIN_SECONDS) {
      logApi("auth", "debug", "Token próximo a expirar; renovando de forma preventiva", {
        expiresInSeconds: remaining
      });
      return getAccessToken({ forceRefresh: true });
    }
    return token;
  } catch (error) {
    const info = normalizeTokenError(error);
    if (info.kind === "transient") {
      logApi("auth", "warn", "Obtención de token falló por red; reintentando con renovación forzada", {
        code: info.code
      });
      return getAccessToken({ forceRefresh: true });
    }
    if (info.kind === "auth_required") {
      logApi("auth", "warn", "Se requiere reautenticación para renovar el token; no se cierra la sesión", {
        code: info.code
      });
      provider.onRenewalFailed?.(info);
    } else {
      logApi("auth", "error", "Error al obtener access token", { code: info.code, reason: info.message });
    }
    return null;
  }
}

export function getNextRenewalDelayMs(token: string | null | undefined): number {
  const remaining = secondsUntilExpiry(token);
  if (remaining === null) {
    // Token opaco o sin `exp`: verificar de nuevo en 5 minutos.
    return 5 * 60_000;
  }
  const delaySeconds = Math.max(15, remaining - JWT_REFRESH_MARGIN_SECONDS);
  return Math.min(Math.max(delaySeconds * 1000, MIN_RENEWAL_DELAY_MS), MAX_RENEWAL_DELAY_MS);
}
