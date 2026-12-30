import type {
  ConsultationRequestDto,
  ConsultationResponseDto,
  CurationRecordDto,
  CurationSubmissionDto,
  DocumentListItemDto,
  DocumentUploadResponseDto,
  ExportDatasetResponseDto,
  OfficialSyncReportDto
} from "../types/api";
import { getAccessToken, shouldAttachBearer } from "../auth/tokenManager";
import {
  API_BASE_URL,
  backoffWithJitter,
  delay,
  describeFetchError,
  fetchWithTimeout,
  isRetryableStatus,
  logApi,
  parseApiError
} from "./http";
import { warmupApi } from "./monitoring";

interface RequestOptions {
  method?: "GET" | "POST";
  body?: BodyInit | null;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  baseBackoffMs?: number;
  auth?: boolean;
  onRetry?: (info: { attempt: number; status: number | null }) => void;
}

function isJwksOrAuthRejection(status: number, message: string): boolean {
  return status === 401 || /jwks|unknown kid|invalid_token|token expired|invalid signature/i.test(message);
}

export async function requestApi<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const url = `${API_BASE_URL}${path}`;
  const timeoutMs = options.timeoutMs ?? 15000;
  const maxRetries = options.retries ?? 0;
  let retryCount = 0;
  let authRetryUsed = false;

  while (true) {
    const token = options.auth === false ? null : await getAccessToken();
    const headers: Record<string, string> = {
      Accept: "application/json",
      ...(options.headers ?? {})
    };
    // Solo adjuntar Bearer cuando hay un JWT RS256 (VITE_AUTH0_AUDIENCE configurada).
    if (shouldAttachBearer(token)) {
      headers.Authorization = `Bearer ${token}`;
    }

    let response: Response;
    let timedOut = false;
    try {
      const result = await fetchWithTimeout(url, {
        method: options.method ?? "GET",
        headers,
        body: options.body,
        timeoutMs
      });
      response = result.response;
      timedOut = result.timedOut;
    } catch (error) {
      const reason = describeFetchError(error);
      if (retryCount < maxRetries) {
        retryCount += 1;
        const waitMs = backoffWithJitter(options.baseBackoffMs ?? 1000, retryCount - 1);
        logApi("client", "warn", `Error de red en ${path}; reintentando en ${waitMs} ms`, {
          attempt: retryCount,
          reason
        });
        await delay(waitMs);
        options.onRetry?.({ attempt: retryCount, status: null });
        continue;
      }
      logApi("client", "error", `Fallo de red en ${path}`, { reason });
      throw new Error(reason === "Error de red desconocido" ? "No se pudo conectar con el servidor." : reason);
    }

    if (response.ok) {
      const text = await response.text();
      return (text ? JSON.parse(text) : undefined) as T;
    }

    const message = await parseApiError(response);

    // El backend rechazó el token o rotó las claves JWKS: renovar silenciosamente y reintentar sin logout.
    if (
      !authRetryUsed &&
      shouldAttachBearer(token) &&
      isJwksOrAuthRejection(response.status, message)
    ) {
      authRetryUsed = true;
      logApi("client", "warn", `Token rechazado (${response.status}); renovando JWKS/access token sin cerrar sesión`, {
        path
      });
      await getAccessToken({ forceRefresh: true });
      continue;
    }

    if ((timedOut || isRetryableStatus(response.status)) && retryCount < maxRetries) {
      retryCount += 1;
      const waitMs = backoffWithJitter(options.baseBackoffMs ?? 1000, retryCount - 1);
      logApi("client", "warn", `Backend respondiendo ${timedOut ? "timeout" : response.status} en ${path}; reintentando en ${waitMs} ms`, {
        attempt: retryCount,
        status: response.status
      });
      await delay(waitMs);
      options.onRetry?.({ attempt: retryCount, status: response.status });
      continue;
    }

    logApi("client", "error", `Error HTTP ${response.status} en ${path}`, { message });
    throw new Error(message);
  }
}

export async function fetchNormativeDocuments(): Promise<DocumentListItemDto[]> {
  return requestApi<DocumentListItemDto[]>("/documents", { retries: 1 });
}

export async function uploadNormativeDocument(formData: FormData): Promise<DocumentUploadResponseDto> {
  return requestApi<DocumentUploadResponseDto>("/documents/upload", {
    method: "POST",
    body: formData,
    timeoutMs: 60000
  });
}

export async function importNormativeUrl(url: string): Promise<DocumentUploadResponseDto> {
  return requestApi<DocumentUploadResponseDto>("/documents/import-url", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
    timeoutMs: 45000
  });
}

export async function syncOfficialSources(
  sources?: string[],
  maxPerSource = 4
): Promise<OfficialSyncReportDto> {
  return requestApi<OfficialSyncReportDto>("/documents/sync-official", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      sources: sources ?? [
        "sunat",
        "el_peruano",
        "congreso",
        "gob_pe_congreso",
        "tribunal_fiscal_gob",
        "tribunal_fiscal_mef",
        "sbs"
      ],
      max_per_source: maxPerSource
    }),
    timeoutMs: 90000
  });
}

/** Compatibilidad con el nombre anterior; delega en el monitor unificado de warmup. */
export async function warmupConsultationEngine(): Promise<void> {
  await warmupApi({ retries: 1 });
}

export async function askTaxConsultation(payload: ConsultationRequestDto): Promise<ConsultationResponseDto> {
  return requestApi<ConsultationResponseDto>("/consultations", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: 45000,
    retries: 2,
    baseBackoffMs: 4000,
    onRetry: () => {
      // Si el backend estaba durmiendo, un warmup en paralelo acelera el despertar.
      void warmupApi({ retries: 0 });
    }
  });
}

export async function fetchPendingCurations(): Promise<CurationRecordDto[]> {
  return requestApi<CurationRecordDto[]>("/curation/pending", { retries: 1 });
}

export async function fetchSupervisorQueue(): Promise<CurationRecordDto[]> {
  return requestApi<CurationRecordDto[]>("/curation/supervisor-queue", { retries: 1 });
}

export async function submitCurationFeedback(payload: CurationSubmissionDto): Promise<CurationRecordDto> {
  return requestApi<CurationRecordDto>("/curation/feedback", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

export async function exportTrainingDataset(batchVersion: string): Promise<ExportDatasetResponseDto> {
  return requestApi<ExportDatasetResponseDto>(
    `/curation/export/${encodeURIComponent(batchVersion)}`,
    { method: "POST", timeoutMs: 45000 }
  );
}

export async function fetchUserRole(
  email: string
): Promise<{ email: string; role: "superadmin" | "supervisor" | "ingesta" | "contador" }> {
  try {
    return await requestApi<{ email: string; role: "superadmin" | "supervisor" | "ingesta" | "contador" }>(
      `/users/role?email=${encodeURIComponent(email)}`,
      { timeoutMs: 8000 }
    );
  } catch (error) {
    logApi("client", "warn", "No se pudo consultar el rol en backend; se usa rol por defecto", {
      reason: error instanceof Error ? error.message : "desconocido"
    });
    return { email, role: "contador" };
  }
}
