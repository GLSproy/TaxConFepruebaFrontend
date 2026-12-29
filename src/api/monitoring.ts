import { useEffect, useState } from "react";
import {
  API_BASE_URL,
  API_ORIGIN,
  backoffWithJitter,
  delay,
  describeFetchError,
  fetchWithTimeout,
  isRetryableStatus,
  logApi,
  parseApiError
} from "./http";

export type ApiHealthState = "unknown" | "healthy" | "warming" | "down";

export interface HealthCheckResult {
  ok: boolean;
  endpoint: string;
  status: number | null;
  attempts: number;
  latencyMs: number;
  service?: string;
  error?: string;
}

export interface WarmupResult {
  ok: boolean;
  endpoint: string;
  status: number | null;
  attempts: number;
  latencyMs: number;
  error?: string;
}

interface ProbeOptions {
  timeoutMs: number;
  retries: number;
  baseBackoffMs: number;
}

const HEALTH_CANDIDATES = [API_ORIGIN ? `${API_ORIGIN}/health` : "", `${API_BASE_URL}/health`].filter(Boolean);
const WARMUP_CANDIDATES = [`${API_BASE_URL}/consultations/warmup`, `${API_BASE_URL}/warmup`];

// 8 s de timeout: se midió un cold-start real de ~4,8 s en <origin>/health.
const DEFAULT_HEALTH_OPTIONS: ProbeOptions = { timeoutMs: 8000, retries: 2, baseBackoffMs: 800 };
const DEFAULT_WARMUP_OPTIONS: ProbeOptions = { timeoutMs: 10000, retries: 2, baseBackoffMs: 1200 };

const MONITOR_INTERVAL_MS = 210_000;
const VISIBILITY_IDLE_MS = 60_000;

let activeHealthEndpoint: string | null = null;
let activeWarmupEndpoint: string | null = null;
let inFlightHealth: Promise<HealthCheckResult> | null = null;
let inFlightWarmup: Promise<WarmupResult> | null = null;
let currentHealthState: ApiHealthState = "unknown";
let lastHealthyAt = 0;

const healthListeners = new Set<(state: ApiHealthState) => void>();
let monitorRefs = 0;
let monitorInterval: number | null = null;
let monitorVisibilityHandler: (() => void) | null = null;

function setHealthState(next: ApiHealthState): void {
  if (currentHealthState === next) {
    return;
  }
  currentHealthState = next;
  logApi("monitor", next === "healthy" ? "info" : "warn", `Estado del backend: ${next}`);
  healthListeners.forEach((listener) => {
    try {
      listener(next);
    } catch {
      // Un suscriptor defectuoso no debe interrumpir el monitoreo.
    }
  });
}

export function getApiHealthState(): ApiHealthState {
  return currentHealthState;
}

export function subscribeApiHealth(listener: (state: ApiHealthState) => void): () => void {
  healthListeners.add(listener);
  return () => healthListeners.delete(listener);
}

export function useApiHealth(): ApiHealthState {
  const [state, setState] = useState<ApiHealthState>(() => getApiHealthState());
  useEffect(() => subscribeApiHealth(setState), []);
  return state;
}

function orderedCandidates(candidates: string[], active: string | null): string[] {
  if (!active) {
    return candidates;
  }
  return [active, ...candidates.filter((candidate) => candidate !== active)];
}

interface ProbeOutcome {
  endpoint: string;
  status: number | null;
  body: unknown;
  latencyMs: number;
  timedOut: boolean;
  error?: string;
}

async function probe(
  scope: "health" | "warmup",
  method: "GET" | "POST",
  candidates: string[],
  active: string | null,
  options: ProbeOptions
): Promise<{ outcome: ProbeOutcome | null; attempts: number; exhaustedCandidates: boolean }> {
  const ordered = orderedCandidates(candidates, active);
  let attempts = 0;

  for (const endpoint of ordered) {
    attempts += 1;
    try {
      const { response, timedOut, latencyMs } = await fetchWithTimeout(endpoint, {
        method,
        cache: "no-store",
        headers: { Accept: "application/json" },
        timeoutMs: options.timeoutMs
      });

      if (timedOut) {
        logApi(scope, "warn", `Timeout tras ${options.timeoutMs} ms`, { endpoint, attempt: attempts });
        return { outcome: { endpoint, status: null, body: null, latencyMs, timedOut, error: "Timeout" }, attempts, exhaustedCandidates: false };
      }

      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }

      if (response.ok) {
        if (scope === "health") {
          activeHealthEndpoint = endpoint;
        } else {
          activeWarmupEndpoint = endpoint;
        }
        logApi(scope, "info", `OK en ${latencyMs} ms (intento ${attempts})`, { endpoint, status: response.status });
        return { outcome: { endpoint, status: response.status, body, latencyMs, timedOut: false }, attempts, exhaustedCandidates: false };
      }

      const detail = await parseApiError(response.clone());
      logApi(scope, response.status >= 500 ? "warn" : "error", `HTTP ${response.status}: ${detail}`, {
        endpoint,
        attempt: attempts,
        latencyMs
      });

      // 404 significa que esta versión del endpoint no existe; probar el siguiente candidato.
      if (response.status === 404 && ordered.length > 1) {
        if (active === endpoint) {
          if (scope === "health") activeHealthEndpoint = null;
          else activeWarmupEndpoint = null;
        }
        continue;
      }

      return {
        outcome: { endpoint, status: response.status, body, latencyMs, timedOut: false, error: detail },
        attempts,
        exhaustedCandidates: false
      };
    } catch (error) {
      const reason = describeFetchError(error);
      logApi(scope, "warn", `Fallo de red: ${reason}`, { endpoint, attempt: attempts });
      return {
        outcome: { endpoint, status: null, body: null, latencyMs: options.timeoutMs, timedOut: false, error: reason },
        attempts,
        exhaustedCandidates: false
      };
    }
  }

  return { outcome: null, attempts, exhaustedCandidates: true };
}

interface ProbeAggregate {
  ok: boolean;
  outcome: ProbeOutcome | null;
  attempts: number;
}

async function runProbeWithRetries(
  scope: "health" | "warmup",
  method: "GET" | "POST",
  candidates: string[],
  options: ProbeOptions
): Promise<ProbeAggregate> {
  const active = scope === "health" ? activeHealthEndpoint : activeWarmupEndpoint;
  let totalAttempts = 0;
  let lastOutcome: ProbeOutcome | null = null;

  for (let retry = 0; retry <= options.retries; retry++) {
    const { outcome, attempts, exhaustedCandidates } = await probe(
      scope,
      method,
      candidates,
      active,
      options
    );
    totalAttempts += attempts;
    lastOutcome = outcome;

    if (outcome && outcome.status !== null && outcome.status >= 200 && outcome.status < 400) {
      return { ok: true, outcome, attempts: totalAttempts };
    }

    // 404 en todos los candidatos: el backend aún no expone este endpoint, no reintentar.
    if (exhaustedCandidates || outcome?.status === 404) {
      break;
    }

    const retryable = !outcome || outcome.status === null || isRetryableStatus(outcome.status);
    if (!retryable || retry === options.retries) {
      break;
    }
    const waitMs = backoffWithJitter(options.baseBackoffMs, retry);
    logApi(scope, "warn", `Cold-start o error 5xx detectado; reintentando en ${waitMs} ms`, {
      attempt: retry + 1,
      status: outcome?.status
    });
    await delay(waitMs);
  }

  const endpoint = active ?? candidates[0];
  const error = lastOutcome?.error ?? "Sin respuesta del backend";
  logApi(scope, "error", "Agotados los reintentos", {
    endpoint,
    status: lastOutcome?.status ?? null,
    attempts: totalAttempts,
    error
  });
  return { ok: false, outcome: lastOutcome, attempts: totalAttempts };
}

function buildHealthResult(agg: ProbeAggregate, fallbackEndpoint: string, timeoutMs: number): HealthCheckResult {
  const outcome = agg.outcome;
  return {
    ok: agg.ok,
    endpoint: outcome?.endpoint ?? fallbackEndpoint,
    status: outcome?.status ?? null,
    attempts: agg.attempts,
    latencyMs: outcome?.latencyMs ?? timeoutMs,
    service: agg.ok ? (outcome?.body as { service?: string } | null)?.service : undefined,
    error: agg.ok ? undefined : outcome?.error ?? "Sin respuesta del backend"
  };
}

function buildWarmupResult(agg: ProbeAggregate, fallbackEndpoint: string, timeoutMs: number): WarmupResult {
  const outcome = agg.outcome;
  return {
    ok: agg.ok,
    endpoint: outcome?.endpoint ?? fallbackEndpoint,
    status: outcome?.status ?? null,
    attempts: agg.attempts,
    latencyMs: outcome?.latencyMs ?? timeoutMs,
    error: agg.ok ? undefined : outcome?.error ?? "Sin respuesta del backend"
  };
}

export function checkApiHealth(
  options: Partial<ProbeOptions> = {}
): Promise<HealthCheckResult> {
  if (inFlightHealth) {
    return inFlightHealth;
  }
  const effective: ProbeOptions = { ...DEFAULT_HEALTH_OPTIONS, ...options };
  inFlightHealth = runProbeWithRetries("health", "GET", HEALTH_CANDIDATES, effective)
    .then((agg) => buildHealthResult(agg, activeHealthEndpoint ?? HEALTH_CANDIDATES[0], effective.timeoutMs))
    .finally(() => {
      inFlightHealth = null;
    });
  void inFlightHealth.then((result) => {
    if (result.ok) {
      lastHealthyAt = Date.now();
      setHealthState("healthy");
    } else {
      setHealthState((result.status !== null && result.status >= 500) || result.error === "Timeout" ? "warming" : "down");
    }
  });
  return inFlightHealth;
}

export function warmupApi(options: Partial<ProbeOptions> = {}): Promise<WarmupResult> {
  if (inFlightWarmup) {
    return inFlightWarmup;
  }
  const effective: ProbeOptions = { ...DEFAULT_WARMUP_OPTIONS, ...options };
  inFlightWarmup = runProbeWithRetries("warmup", "POST", WARMUP_CANDIDATES, effective)
    .then((agg) => buildWarmupResult(agg, activeWarmupEndpoint ?? WARMUP_CANDIDATES[0], effective.timeoutMs))
    .finally(() => {
      inFlightWarmup = null;
    });
  void inFlightWarmup.then((result) => {
    if (!result.ok) {
      setHealthState(result.status !== null && result.status >= 500 ? "warming" : "down");
    }
  });
  return inFlightWarmup;
}

/** Despierta el backend y confirma que `/health` responde antes de la primera consulta. */
export async function runWarmupCycle(): Promise<{ warmup: WarmupResult; health: HealthCheckResult }> {
  const warmup = await warmupApi();
  const health = await checkApiHealth({ retries: 1 });
  return { warmup, health };
}

export function startApiMonitoring(): () => void {
  monitorRefs += 1;
  if (monitorRefs > 1) {
    return stopApiMonitoringRef;
  }

  logApi("monitor", "info", "Iniciando monitoreo de backend", {
    healthCandidates: HEALTH_CANDIDATES,
    warmupCandidates: WARMUP_CANDIDATES
  });
  void runWarmupCycle();

  monitorInterval = window.setInterval(() => {
    if (document.visibilityState === "visible") {
      void runWarmupCycle();
    }
  }, MONITOR_INTERVAL_MS);

  monitorVisibilityHandler = () => {
    if (document.visibilityState === "visible" && Date.now() - lastHealthyAt > VISIBILITY_IDLE_MS) {
      logApi("monitor", "debug", "Pestaña activa tras inactividad; verificando backend");
      void runWarmupCycle();
    }
  };
  document.addEventListener("visibilitychange", monitorVisibilityHandler);

  return stopApiMonitoringRef;
}

function stopApiMonitoringRef(): void {
  monitorRefs = Math.max(0, monitorRefs - 1);
  if (monitorRefs > 0) {
    return;
  }
  if (monitorInterval !== null) {
    window.clearInterval(monitorInterval);
    monitorInterval = null;
  }
  if (monitorVisibilityHandler) {
    document.removeEventListener("visibilitychange", monitorVisibilityHandler);
    monitorVisibilityHandler = null;
  }
  logApi("monitor", "debug", "Monitoreo de backend detenido");
}
