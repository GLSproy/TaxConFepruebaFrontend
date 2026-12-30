export type TaxEventStatus = "scheduled" | "pending" | "in_review" | "completed" | "cancelled";
export type TaxType = "fv_621" | "fv_617" | "igv" | "renta" | "sire" | "tribunal_fiscal" | "otro";
export type TaxRegime = "general" | "rus" | "mype" | "no_domiciliados" | "otro";
export type ReminderChannel = "in_app" | "email" | "whatsapp";
export type ReminderStatus = "pending" | "sent" | "snoozed" | "dismissed";
export type ShortFollowUpCode = "es 4";

export interface TaxCalendarEvent {
  id: string;
  code: string;
  title: string;
  description: string | null;
  periodMonth: string; // YYYY-MM-DD (primer día del mes)
  dueDate: string; // YYYY-MM-DD
  dueTime: string | null;
  authority: string;
  taxType: TaxType;
  regime: TaxRegime;
  status: TaxEventStatus;
  metadata?: Record<string, unknown>;
}

export interface Reminder {
  id: string;
  eventId: string | null;
  userId: string | null;
  title: string;
  message: string | null;
  notifyAt: string; // ISO 8601
  channel: ReminderChannel;
  status: ReminderStatus;
  followUpCode: ShortFollowUpCode | null;
  isShortFollowUp: boolean;
  sentAt: string | null;
}

export interface IngestionJob {
  id: string;
  source: string;
  jobType: "sync_official" | "upload" | "import_url" | "calendar_refresh";
  status: "queued" | "running" | "succeeded" | "partial" | "failed";
  documentsCount: number;
  errorsCount: number;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CalendarSnapshot {
  source: "api" | "local";
  events: TaxCalendarEvent[];
  reminders: Reminder[];
}

/** DTOs alineados con las columnas snake_case de la migración de Supabase. */
export interface TaxCalendarEventDto {
  id: string;
  code: string;
  title: string;
  description?: string | null;
  period_month: string;
  due_date: string;
  due_time?: string | null;
  authority?: string;
  tax_type: TaxType;
  regime: TaxRegime;
  status: TaxEventStatus;
  metadata?: Record<string, unknown>;
}

export interface ReminderDto {
  id: string;
  event_id?: string | null;
  user_id?: string | null;
  title: string;
  message?: string | null;
  notify_at: string;
  channel: ReminderChannel;
  status: ReminderStatus;
  follow_up_code?: ShortFollowUpCode | null;
  is_short_follow_up?: boolean;
  sent_at?: string | null;
}
