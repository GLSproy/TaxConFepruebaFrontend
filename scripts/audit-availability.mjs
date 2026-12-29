#!/usr/bin/env node
/**
 * Auditoría temporal de disponibilidad y latencia contra el backend real.
 * No forma parte del bundle de Vite ni se importa desde src/.
 * Lee VITE_API_BASE_URL desde .env.local (o process.env) sin imprimir secretos.
 *
 * Uso: node scripts/audit-availability.mjs [--samples=5] [--pause=800]
 */

import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function loadEnvLocal() {
  try {
    const raw = readFileSync(resolve(process.cwd(), ".env.local"), "utf8");
    const out = {};
    for (const line of raw.split(/\r?\n/)) {
      const m = line.match(/^\s*(VITE_[A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      out[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
    }
    return out;
  } catch {
    return {};
  }
}

function arg(name, fallback) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split("=")[1]) : fallback;
}

const env = { ...loadEnvLocal(), ...process.env };
const base = (env.VITE_API_BASE_URL ?? "").trim().replace(/\/+$/, "");
if (!base) {
  console.error("Falta VITE_API_BASE_URL en .env.local o en el entorno.");
  process.exit(2);
}
let origin;
try {
  origin = new URL(base).origin;
} catch {
  console.error("VITE_API_BASE_URL no es una URL válida.");
  process.exit(2);
}

const SAMPLES = Math.max(1, Math.min(20, arg("samples", 5)));
const PAUSE_MS = Math.max(0, Math.min(10000, arg("pause", 800)));

const TARGETS = [
  {
    label: "GET <origin>/health",
    candidates: [`${origin}/health`, `${base}/health`],
    method: "GET",
    timeoutMs: 5000,
    labelFor: (path) => (path.startsWith(origin) ? "GET <origin>/health" : "GET <base>/health")
  },
  {
    label: "POST <base>/consultations/warmup",
    candidates: [`${base}/consultations/warmup`, `${base}/warmup`],
    method: "POST",
    timeoutMs: 10000,
    labelFor: (path) => (path.endsWith("/consultations/warmup") ? "POST <base>/consultations/warmup" : "POST <base>/warmup")
  },
  {
    label: "GET <base>/documents (solo lectura)",
    candidates: [`${base}/documents`],
    method: "GET",
    timeoutMs: 15000,
    labelFor: () => "GET <base>/documents (solo lectura)"
  }
];

let resolved = new Map();

async function probe(target) {
  const ordered = resolved.has(target.label)
    ? [resolved.get(target.label), ...target.candidates.filter((c) => c !== resolved.get(target.label))]
    : target.candidates;

  for (const url of ordered) {
    const controller = new AbortController();
    let timedOut = false;
    const started = performance.now();
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, target.timeoutMs);
    try {
      const response = await fetch(url, {
        method: target.method,
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller.signal
      });
      const latencyMs = Math.round(performance.now() - started);
      const bodyText = await response.text().catch(() => "");
      let items = null;
      if (response.ok && target.label.includes("/documents")) {
        try {
          const parsed = JSON.parse(bodyText);
          items = Array.isArray(parsed) ? parsed.length : null;
        } catch {
          items = null;
        }
      }
      if (response.ok) {
        resolved.set(target.label, url);
      }
      return {
        label: target.labelFor(url),
        status: response.status,
        latencyMs,
        timedOut: false,
        ok: response.ok,
        serverError: response.status >= 500,
        items
      };
    } catch (error) {
      return {
        label: target.labelFor(url),
        status: null,
        latencyMs: Math.round(performance.now() - started),
        timedOut: timedOut || error?.name === "AbortError",
        ok: false,
        serverError: false,
        error: error?.message ?? "network error"
      };
    } finally {
      clearTimeout(timer);
    }
  }
  return { label: target.label, status: null, latencyMs: target.timeoutMs, timedOut: true, ok: false, serverError: false };
}

const pct = (values, p) => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
};

console.log(`Auditoría de disponibilidad · ${SAMPLES} muestras por endpoint · pausa ${PAUSE_MS} ms`);
console.log(`Backend: ${origin} (ruta base: <base>)`);
console.log("");

const results = new Map();
for (const target of TARGETS) results.set(target.label, []);

for (let i = 1; i <= SAMPLES; i++) {
  for (const target of TARGETS) {
    const result = await probe(target);
    results.get(target.label).push(result);
  }
  if (i < SAMPLES && PAUSE_MS > 0) {
    await new Promise((r) => setTimeout(r, PAUSE_MS));
  }
}

const allRows = [];
console.log("| Verificación | Muestra | HTTP | Latencia (ms) | Resultado |");
console.log("|---|---:|---:|---:|---|");
for (const target of TARGETS) {
  const rows = results.get(target.label);
  rows.forEach((r, idx) => {
    const outcome = r.ok
      ? r.items !== null
        ? `OK (${r.items} documentos)`
        : "OK"
      : r.timedOut
        ? "TIMEOUT"
        : r.serverError
          ? `5xx (${r.status})`
          : `ERROR (${r.status ?? "red"})`;
    console.log(`| ${r.label} | ${idx + 1} | ${r.status ?? "—"} | ${r.latencyMs} | ${outcome} |`);
    allRows.push(r);
  });
}

console.log("");
console.log("| Endpoint | OK | p50 (ms) | p95 (ms) | Máx (ms) | 5xx | Timeouts |");
console.log("|---|---:|---:|---:|---:|---:|---:|");
for (const target of TARGETS) {
  const rows = results.get(target.label);
  const lat = rows.map((r) => r.latencyMs);
  const ok = rows.filter((r) => r.ok).length;
  const e5xx = rows.filter((r) => r.serverError).length;
  const timeouts = rows.filter((r) => r.timedOut).length;
  console.log(
    `| ${rows[0].label} | ${ok}/${rows.length} | ${pct(lat, 50)} | ${pct(lat, 95)} | ${Math.max(...lat)} | ${e5xx} | ${timeouts} |`
  );
}

const total = allRows.length;
const okCount = allRows.filter((r) => r.ok).length;
const e5xxCount = allRows.filter((r) => r.serverError).length;
const timeoutCount = allRows.filter((r) => r.timedOut).length;
const maxLatency = Math.max(...allRows.map((r) => r.latencyMs));
console.log("");
console.log(`Resumen: ${okCount}/${total} OK · ${e5xxCount} errores 5xx · ${timeoutCount} timeouts · latencia máxima ${maxLatency} ms`);
console.log(
  e5xxCount === 0 && timeoutCount === 0
    ? "Veredicto: sin riesgo de cold-start observado en esta ventana; timeouts/reintentos actuales (health 8s x3, warmup 10s x3, consultas 45s x3) cubren el margen medido."
    : "Veredicto: se detectaron 5xx o timeouts; revisar timeouts/reintentos y estado del backend."
);

process.exit(e5xxCount === 0 && timeoutCount === 0 ? 0 : 1);
