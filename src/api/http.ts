export type LogLevel = "debug" | "info" | "warn" | "error";

const RAW_API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000/api/v1").trim();

export const API_BASE_URL = RAW_API_BASE_URL.replace(/\/+$/, "");

function resolveOrigin(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return "";
  }
}

export const API_ORIGIN = resolveOrigin(API_BASE_URL);

export function logApi(
  scope: string,
  level: LogLevel,
  message: string,
  meta?: Record<string, unknown>
): void {
  if (level === "debug" && !import.meta.env.DEV) {
    return;
  }
  const method = level === "debug" ? "debug" : level === "info" ? "info" : level;
  const prefix = `[TaxConFe][${scope}] ${message}`;
  const payload = meta ? { at: new Date().toISOString(), ...meta } : { at: new Date().toISOString() };
  // Nunca registrar headers, tokens ni valores de entorno.
  console[method](prefix, payload);
}

export function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export interface TimedFetchInit extends RequestInit {
  timeoutMs?: number;
}

export interface TimedFetchResult {
  response: Response;
  timedOut: boolean;
  latencyMs: number;
}

export async function fetchWithTimeout(
  url: string,
  init: TimedFetchInit = {}
): Promise<TimedFetchResult> {
  const { timeoutMs = 12000, ...requestInit } = init;
  const controller = new AbortController();
  let timedOut = false;
  const startedAt = performance.now();

  const timer = window.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(url, {
      ...requestInit,
      signal: controller.signal
    });
    return {
      response,
      timedOut,
      latencyMs: Math.round(performance.now() - startedAt)
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export function describeFetchError(error: unknown, timedOut = false): string {
  if (timedOut) {
    return "Timeout de conexión con el backend";
  }
  if (error instanceof DOMException && error.name === "AbortError") {
    return "Solicitud cancelada";
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Error de red desconocido";
}

export async function parseApiError(response: Response): Promise<string> {
  try {
    const data = await response.json();
    if (typeof data?.detail === "string") {
      return data.detail;
    }
    if (typeof data?.message === "string") {
      return data.message;
    }
  } catch {
    // El cuerpo puede no ser JSON (por ejemplo, un 502 de Vercel/Modal).
  }
  return `Error HTTP ${response.status}`;
}

export function backoffWithJitter(baseMs: number, attempt: number): number {
  const exponential = baseMs * Math.pow(2, attempt);
  const jitter = Math.round(Math.random() * Math.min(400, baseMs));
  return exponential + jitter;
}
