import { logApi } from "./http";
import { requestApi } from "./client";
import type {
  CalendarSnapshot,
  Reminder,
  ReminderDto,
  ShortFollowUpCode,
  TaxCalendarEvent,
  TaxCalendarEventDto
} from "../types/calendar";

/** Etiqueta de seguimiento corto acordada con el equipo ('es 4' = ventana de 4 días). */
export const SHORT_FOLLOW_UP_CODE: ShortFollowUpCode = "es 4";
export const SHORT_FOLLOW_UP_DAYS = 4;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

function formatLocalDate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function atTime(base: Date, day: number, hour: number): string {
  return new Date(base.getFullYear(), base.getMonth(), day, hour, 0, 0).toISOString();
}

function monthDate(base: Date, monthOffset: number, day: number): Date {
  const year = base.getFullYear();
  const month = base.getMonth() + monthOffset;
  const maxDay = new Date(year, month + 1, 0).getDate();
  return new Date(year, month, Math.min(day, maxDay));
}

/** Datos públicos de demostración; no contienen información de clientes ni credenciales. */
function buildLocalSnapshot(): CalendarSnapshot {
  const today = new Date();
  const thisMonth = monthDate(today, 0, 1);
  const nextMonth = monthDate(today, 1, 1);
  const pThis = formatLocalDate(thisMonth);
  const pNext = formatLocalDate(nextMonth);

  const due = (month: Date, day: number) => formatLocalDate(monthDate(new Date(month.getFullYear(), month.getMonth(), 1), 0, day));

  const events: TaxCalendarEvent[] = [
    {
      id: `evt-sire-${pThis}`,
      code: "SIRE-MENSUAL",
      title: "Registro de Compras y Ventas · SIRE",
      description: "Consolidación y validación de comprobantes electrónicos del periodo.",
      periodMonth: pThis,
      dueDate: due(thisMonth, 12),
      dueTime: null,
      authority: "SUNAT",
      taxType: "sire",
      regime: "general",
      status: "completed",
      metadata: { demo: true }
    },
    {
      id: `evt-621-${pThis}`,
      code: "FV621-RENTA",
      title: "Declaración Jurada Mensual de Renta (FV 621)",
      description: "Aplicación de casillas 173/175, saldo a favor e ITAN (328) según régimen.",
      periodMonth: pThis,
      dueDate: due(thisMonth, 18),
      dueTime: "23:59",
      authority: "SUNAT",
      taxType: "fv_621",
      regime: "general",
      status: "pending",
      metadata: { demo: true, forms: ["621"] }
    },
    {
      id: `evt-617-${pThis}`,
      code: "FV617-IGV",
      title: "Declaración Jurada Mensual del IGV (FV 617)",
      description: "Crédito fiscal vinculado al FV 621 y pagos del periodo.",
      periodMonth: pThis,
      dueDate: due(thisMonth, 22),
      dueTime: "23:59",
      authority: "SUNAT",
      taxType: "fv_617",
      regime: "general",
      status: "pending",
      metadata: { demo: true, forms: ["617"] }
    },
    {
      id: `evt-cron-${pThis}`,
      code: "CRONO-RUC",
      title: "Cronograma de pagos SUNAT (según último dígito de RUC)",
      description: "Fechas referenciales; confirmar siempre con el cronograma oficial vigente.",
      periodMonth: pThis,
      dueDate: due(thisMonth, 27),
      dueTime: null,
      authority: "SUNAT",
      taxType: "otro",
      regime: "general",
      status: "scheduled",
      metadata: { demo: true }
    },
    {
      id: `evt-621-${pNext}`,
      code: "FV621-RENTA",
      title: "Declaración Jurada Mensual de Renta (FV 621) · Mes siguiente",
      description: "Cierre mensual siguiente; programar seguimiento corto 'es 4'.",
      periodMonth: pNext,
      dueDate: due(nextMonth, 18),
      dueTime: "23:59",
      authority: "SUNAT",
      taxType: "fv_621",
      regime: "general",
      status: "scheduled",
      metadata: { demo: true, forms: ["621"] }
    },
    {
      id: `evt-617-${pNext}`,
      code: "FV617-IGV",
      title: "Declaración Jurada Mensual del IGV (FV 617) · Mes siguiente",
      description: "Validación de crédito fiscal y conciliación con SIRE.",
      periodMonth: pNext,
      dueDate: due(nextMonth, 22),
      dueTime: "23:59",
      authority: "SUNAT",
      taxType: "fv_617",
      regime: "general",
      status: "scheduled",
      metadata: { demo: true, forms: ["617"] }
    }
  ];

  const reminders: Reminder[] = [
    {
      id: `rem-es4-621-${pThis}`,
      eventId: `evt-621-${pThis}`,
      userId: null,
      title: `Seguimiento corto '${SHORT_FOLLOW_UP_CODE}' · Revisión FV 621`,
      message: "Verificar casillas 173/175, saldo a favor de Renta e ITAN antes del vencimiento.",
      notifyAt: atTime(thisMonth, Math.max(1, 18 - SHORT_FOLLOW_UP_DAYS), 9),
      channel: "in_app",
      status: "pending",
      followUpCode: SHORT_FOLLOW_UP_CODE,
      isShortFollowUp: true,
      sentAt: null
    },
    {
      id: `rem-es4-617-${pThis}`,
      eventId: `evt-617-${pThis}`,
      userId: null,
      title: `Seguimiento corto '${SHORT_FOLLOW_UP_CODE}' · Crédito fiscal IGV`,
      message: "Amarar el crédito fiscal del FV 617 con la información del FV 621 y SIRE.",
      notifyAt: atTime(thisMonth, Math.max(1, 22 - SHORT_FOLLOW_UP_DAYS), 9),
      channel: "email",
      status: "pending",
      followUpCode: SHORT_FOLLOW_UP_CODE,
      isShortFollowUp: true,
      sentAt: null
    },
    {
      id: `rem-sire-${pThis}`,
      eventId: `evt-sire-${pThis}`,
      userId: null,
      title: "Carga de comprobantes SIRE",
      message: "Confirmar que no existan facturas observadas en el RCE.",
      notifyAt: atTime(thisMonth, 8, 9),
      channel: "in_app",
      status: "sent",
      followUpCode: null,
      isShortFollowUp: false,
      sentAt: atTime(thisMonth, 8, 9)
    },
    {
      id: `rem-es4-621-${pNext}`,
      eventId: `evt-621-${pNext}`,
      userId: null,
      title: `Seguimiento corto '${SHORT_FOLLOW_UP_CODE}' · Cierre FV 621`,
      message: "Revisar determinación del impuesto y libramiento antes de 4 días del vencimiento.",
      notifyAt: atTime(nextMonth, Math.max(1, 18 - SHORT_FOLLOW_UP_DAYS), 9),
      channel: "in_app",
      status: "pending",
      followUpCode: SHORT_FOLLOW_UP_CODE,
      isShortFollowUp: true,
      sentAt: null
    }
  ];

  return { source: "local", events, reminders };
}

export function getLocalCalendarSnapshot(): CalendarSnapshot {
  return JSON.parse(JSON.stringify(buildLocalSnapshot())) as CalendarSnapshot;
}

function mapEvent(dto: TaxCalendarEventDto): TaxCalendarEvent {
  return {
    id: dto.id,
    code: dto.code,
    title: dto.title,
    description: dto.description ?? null,
    periodMonth: dto.period_month,
    dueDate: dto.due_date,
    dueTime: dto.due_time ?? null,
    authority: dto.authority ?? "SUNAT",
    taxType: dto.tax_type,
    regime: dto.regime,
    status: dto.status,
    metadata: dto.metadata
  };
}

function mapReminder(dto: ReminderDto): Reminder {
  const followUpCode = dto.follow_up_code ?? null;
  return {
    id: dto.id,
    eventId: dto.event_id ?? null,
    userId: dto.user_id ?? null,
    title: dto.title,
    message: dto.message ?? null,
    notifyAt: dto.notify_at,
    channel: dto.channel,
    status: dto.status,
    followUpCode,
    isShortFollowUp: dto.is_short_follow_up ?? followUpCode === SHORT_FOLLOW_UP_CODE,
    sentAt: dto.sent_at ?? null
  };
}

/**
 * Carga el calendario desde la API oficial cuando VITE_CALENDAR_API_ENABLED=true.
 * Mientras el backend/Supabase no esté conectado, usa datos locales sin lanzar 404.
 */
export async function loadCalendarSnapshot(): Promise<CalendarSnapshot> {
  if (import.meta.env.VITE_CALENDAR_API_ENABLED !== "true") {
    return getLocalCalendarSnapshot();
  }
  try {
    const [events, reminders] = await Promise.all([
      requestApi<TaxCalendarEventDto[]>("/calendar/events", { retries: 1, timeoutMs: 10000 }),
      requestApi<ReminderDto[]>("/calendar/reminders", { retries: 1, timeoutMs: 10000 })
    ]);
    logApi("calendar", "info", "Calendario cargado desde la API", {
      events: events.length,
      reminders: reminders.length
    });
    return { source: "api", events: events.map(mapEvent), reminders: reminders.map(mapReminder) };
  } catch (error) {
    logApi("calendar", "warn", "API de calendario no disponible; usando respaldo local", {
      reason: error instanceof Error ? error.message : "desconocido"
    });
    return getLocalCalendarSnapshot();
  }
}

export function daysUntil(date: string, now: Date = new Date()): number {
  // Las fechas YYYY-MM-DD se interpretan en hora local para no desplazar un día en zonas UTC-x.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const target = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(date);
  if (Number.isNaN(target.getTime())) {
    return Number.POSITIVE_INFINITY;
  }
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  return Math.round((startTarget - startToday) / 86_400_000);
}

export function isInShortFollowUpWindow(date: string, now: Date = new Date()): boolean {
  const remaining = daysUntil(date, now);
  return remaining >= 0 && remaining <= SHORT_FOLLOW_UP_DAYS;
}
