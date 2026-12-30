import { useEffect, useMemo, useState } from "react";
import {
  daysUntil,
  getLocalCalendarSnapshot,
  isInShortFollowUpWindow,
  loadCalendarSnapshot,
  SHORT_FOLLOW_UP_CODE,
  SHORT_FOLLOW_UP_DAYS
} from "../api/calendar";
import { useAppAuth } from "../auth/AuthBridge";
import type {
  CalendarSnapshot,
  Reminder,
  ReminderChannel,
  ReminderStatus,
  TaxCalendarEvent,
  TaxEventStatus,
  TaxRegime,
  TaxType
} from "../types/calendar";

type EventFilter = "all" | "upcoming" | "pending" | "completed";

const TAX_TYPE_LABELS: Record<TaxType, string> = {
  fv_621: "FV 621 · Renta",
  fv_617: "FV 617 · IGV",
  igv: "IGV",
  renta: "Renta",
  sire: "SIRE",
  tribunal_fiscal: "Tribunal Fiscal",
  otro: "Cronograma / Otro"
};

const REGIME_LABELS: Record<TaxRegime, string> = {
  general: "Régimen General",
  rus: "RUS",
  mype: "MYPE",
  no_domiciliados: "No domiciliados",
  otro: "Otro"
};

const EVENT_STATUS_LABELS: Record<TaxEventStatus, string> = {
  scheduled: "Programado",
  pending: "Pendiente",
  in_review: "En revisión",
  completed: "Completado",
  cancelled: "Cancelado"
};

const EVENT_STATUS_CLASS: Record<TaxEventStatus, string> = {
  scheduled: "badge",
  pending: "badge badge-amber",
  in_review: "badge badge-amber",
  completed: "badge badge-emerald",
  cancelled: "badge"
};

const CHANNEL_LABELS: Record<ReminderChannel, string> = {
  in_app: "En app",
  email: "Correo",
  whatsapp: "WhatsApp"
};

const REMINDER_STATUS_LABELS: Record<ReminderStatus, string> = {
  pending: "Pendiente",
  sent: "Enviado",
  snoozed: "Pospuesto",
  dismissed: "Descartado"
};

function formatDate(value: string): string {
  const parsed = new Date(value.length === 10 ? `${value}T12:00:00` : value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return new Intl.DateTimeFormat("es-PE", {
    day: "2-digit",
    month: "short",
    year: "numeric"
  }).format(parsed);
}

function formatMonthLabel(isoMonth: string): string {
  const parsed = new Date(`${isoMonth}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    return isoMonth;
  }
  return new Intl.DateTimeFormat("es-PE", { month: "long", year: "numeric" }).format(parsed);
}

function formatRelativeDays(days: number): string {
  if (!Number.isFinite(days)) {
    return "—";
  }
  if (days < 0) {
    return `Venció hace ${Math.abs(days)} d`;
  }
  if (days === 0) {
    return "Hoy";
  }
  if (days === 1) {
    return "Mañana";
  }
  return `En ${days} días`;
}

export function CalendarPage() {
  const { user } = useAppAuth();
  const canManageEvents = user?.role === "superadmin" || user?.role === "ingesta";
  const canOperateReminders =
    canManageEvents || user?.role === "supervisor";

  const [snapshot, setSnapshot] = useState<CalendarSnapshot>(() => getLocalCalendarSnapshot());
  const [monthFilter, setMonthFilter] = useState<string>("");
  const [typeFilter, setTypeFilter] = useState<"all" | TaxType>("all");
  const [eventFilter, setEventFilter] = useState<EventFilter>("all");
  const [onlyShortFollowUp, setOnlyShortFollowUp] = useState(false);
  const [localNotice, setLocalNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadCalendarSnapshot().then((loaded) => {
      if (active) {
        setSnapshot(loaded);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const months = useMemo(
    () => Array.from(new Set(snapshot.events.map((e) => e.periodMonth))).sort(),
    [snapshot.events]
  );
  const activeMonth = monthFilter && months.includes(monthFilter) ? monthFilter : months[0] ?? "";

  const monthEvents = useMemo(
    () => snapshot.events.filter((event) => event.periodMonth === activeMonth),
    [snapshot.events, activeMonth]
  );

  const visibleEvents = useMemo(() => {
    return monthEvents.filter((event) => {
      if (typeFilter !== "all" && event.taxType !== typeFilter) {
        return false;
      }
      if (eventFilter === "pending") {
        return event.status === "pending" || event.status === "in_review";
      }
      if (eventFilter === "completed") {
        return event.status === "completed";
      }
      if (eventFilter === "upcoming") {
        return event.status !== "completed" && event.status !== "cancelled" && daysUntil(event.dueDate) >= 0;
      }
      return true;
    });
  }, [monthEvents, typeFilter, eventFilter]);

  const visibleEventIds = useMemo(() => new Set(visibleEvents.map((e) => e.id)), [visibleEvents]);

  const visibleReminders = useMemo(() => {
    return snapshot.reminders
      .filter((reminder) => {
        if (reminder.eventId && !visibleEventIds.has(reminder.eventId)) {
          return false;
        }
        if (onlyShortFollowUp) {
          return reminder.isShortFollowUp || isInShortFollowUpWindow(reminder.notifyAt);
        }
        return true;
      })
      .sort((a, b) => new Date(a.notifyAt).getTime() - new Date(b.notifyAt).getTime());
  }, [snapshot.reminders, visibleEventIds, onlyShortFollowUp]);

  const kpis = useMemo(() => {
    const dueSoon = snapshot.events.filter(
      (e) => e.status !== "completed" && e.status !== "cancelled" && isInShortFollowUpWindow(e.dueDate)
    ).length;
    const es4Active = snapshot.reminders.filter(
      (r) => r.isShortFollowUp && r.status === "pending"
    ).length;
    const pendingReminders = snapshot.reminders.filter((r) => r.status === "pending").length;
    const overdue = snapshot.events.filter(
      (e) => e.status !== "completed" && e.status !== "cancelled" && daysUntil(e.dueDate) < 0
    ).length;
    return { dueSoon, es4Active, pendingReminders, overdue };
  }, [snapshot]);

  function updateReminder(id: string, patch: Partial<Reminder>, notice: string) {
    if (!canOperateReminders) {
      return;
    }
    setSnapshot((prev) => ({
      ...prev,
      reminders: prev.reminders.map((r) => (r.id === id ? { ...r, ...patch } : r))
    }));
    setLocalNotice(`${notice} (cambio local hasta conectar la API de Supabase).`);
  }

  function toggleShortFollowUp(reminder: Reminder) {
    const next = !reminder.isShortFollowUp;
    updateReminder(
      reminder.id,
      {
        isShortFollowUp: next,
        followUpCode: next ? SHORT_FOLLOW_UP_CODE : null
      },
      next ? `Seguimiento corto '${SHORT_FOLLOW_UP_CODE}' activado` : `Seguimiento corto '${SHORT_FOLLOW_UP_CODE}' desactivado`
    );
  }

  function toggleEventCompletion(event: TaxCalendarEvent) {
    if (!canManageEvents) {
      return;
    }
    const nextStatus: TaxEventStatus = event.status === "completed" ? "pending" : "completed";
    setSnapshot((prev) => ({
      ...prev,
      events: prev.events.map((e) => (e.id === event.id ? { ...e, status: nextStatus } : e))
    }));
    setLocalNotice(
      `${event.title}: estado ${EVENT_STATUS_LABELS[nextStatus].toLowerCase()} (cambio local hasta conectar la API).`
    );
  }

  function getEventTitle(eventId: string | null): string {
    if (!eventId) {
      return "Aviso general del estudio";
    }
    return snapshot.events.find((e) => e.id === eventId)?.title ?? "Evento asociado";
  }

  return (
    <section className="page-scroll calendar-page">
      <div className="page-header">
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <h2>Calendario Tributario</h2>
          <span className="badge badge-amber nowrap-badge">Seguimiento corto: '{SHORT_FOLLOW_UP_CODE}'</span>
          <span className={`badge ${snapshot.source === "api" ? "badge-emerald" : ""} nowrap-badge`}>
            {snapshot.source === "api" ? "Datos desde API" : "Datos locales de demostración"}
          </span>
        </div>
        <p>
          Cronograma de obligaciones mensuales, vencimientos y recordatorios con alerta de seguimiento corto hasta{" "}
          {SHORT_FOLLOW_UP_DAYS} días antes del hito. Las fechas locales son referenciales: valida siempre el cronograma
          oficial SUNAT vigente.
        </p>
      </div>

      <div className="calendar-kpi-grid">
        <div className="card calendar-kpi-card">
          <span>Vencen en ≤ {SHORT_FOLLOW_UP_DAYS} días</span>
          <strong>{kpis.dueSoon}</strong>
          <small>Ventana de seguimiento corto</small>
        </div>
        <div className="card calendar-kpi-card">
          <span>Alertas '{SHORT_FOLLOW_UP_CODE}' activas</span>
          <strong>{kpis.es4Active}</strong>
          <small>Recordatorios pendientes etiquetados</small>
        </div>
        <div className="card calendar-kpi-card">
          <span>Recordatorios pendientes</span>
          <strong>{kpis.pendingReminders}</strong>
          <small>En app, correo o WhatsApp</small>
        </div>
        <div className="card calendar-kpi-card">
          <span>Obligaciones vencidas</span>
          <strong>{kpis.overdue}</strong>
          <small>Requieren regularización</small>
        </div>
      </div>

      {localNotice && (
        <div className="alert alert-success calendar-notice" role="status">
          {localNotice}
        </div>
      )}

      <div className="card calendar-filter-card">
        <div className="filter-toolbar" style={{ marginTop: 0, marginBottom: 12 }}>
          <select
            className="filter-select"
            aria-label="Filtrar por periodo"
            value={activeMonth}
            onChange={(e) => setMonthFilter(e.target.value)}
          >
            {months.map((month) => (
              <option key={month} value={month}>
                {formatMonthLabel(month)}
              </option>
            ))}
          </select>
          <select
            className="filter-select"
            aria-label="Filtrar por tipo de obligación"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as "all" | TaxType)}
          >
            <option value="all">Todas las obligaciones</option>
            {(Object.keys(TAX_TYPE_LABELS) as TaxType[]).map((key) => (
              <option key={key} value={key}>
                {TAX_TYPE_LABELS[key]}
              </option>
            ))}
          </select>
          <select
            className="filter-select"
            aria-label="Filtrar por estado"
            value={eventFilter}
            onChange={(e) => setEventFilter(e.target.value as EventFilter)}
          >
            <option value="all">Todos los estados</option>
            <option value="upcoming">Próximos</option>
            <option value="pending">Pendientes / en revisión</option>
            <option value="completed">Completados</option>
          </select>
          <button
            type="button"
            className={`btn btn-xs ${onlyShortFollowUp ? "btn-primary" : "btn-secondary"}`}
            aria-pressed={onlyShortFollowUp}
            onClick={() => setOnlyShortFollowUp((prev) => !prev)}
          >
            Solo '{SHORT_FOLLOW_UP_CODE}' / ≤ {SHORT_FOLLOW_UP_DAYS} días
          </button>
        </div>
        <p className="calendar-legend">
          <strong>'{SHORT_FOLLOW_UP_CODE}'</strong> = seguimiento corto: aviso programado hasta{" "}
          {SHORT_FOLLOW_UP_DAYS} días antes del vencimiento para revisar casillas, crédito fiscal y pagos sin dejar todo
          para el último día.
          {!canOperateReminders && " Tu rol tiene acceso de solo lectura a calendario y recordatorios."}
        </p>
      </div>

      <div className="calendar-columns">
        <div className="card calendar-events-card">
          <div className="calendar-section-header">
            <h3>Cronograma de obligaciones</h3>
            <span className="badge nowrap-badge">{visibleEvents.length} registros</span>
          </div>
          {visibleEvents.length === 0 ? (
            <p className="chunk-body">No hay obligaciones para los filtros seleccionados.</p>
          ) : (
            <div className="table-responsive">
              <table className="table calendar-table">
                <thead>
                  <tr>
                    <th>Vencimiento</th>
                    <th>Obligación</th>
                    <th>Régimen</th>
                    <th>Estado</th>
                    {canManageEvents && <th>Acción</th>}
                  </tr>
                </thead>
                <tbody>
                  {visibleEvents.map((event) => {
                    const days = daysUntil(event.dueDate);
                    const soon = event.status !== "completed" && isInShortFollowUpWindow(event.dueDate);
                    return (
                      <tr key={event.id}>
                        <td className="calendar-due-cell">
                          <strong>{formatDate(event.dueDate)}</strong>
                          <small className={days < 0 ? "calendar-overdue-text" : soon ? "calendar-soon-text" : ""}>
                            {event.status === "completed" ? "Completado" : formatRelativeDays(days)}
                          </small>
                          {soon && <span className="badge badge-amber nowrap-badge">{SHORT_FOLLOW_UP_CODE}</span>}
                        </td>
                        <td>
                          <strong>{event.title}</strong>
                          <small className="calendar-muted-line">
                            {TAX_TYPE_LABELS[event.taxType]} · {event.authority} · {event.code}
                          </small>
                          {event.description && <small className="calendar-muted-line">{event.description}</small>}
                        </td>
                        <td>{REGIME_LABELS[event.regime]}</td>
                        <td>
                          <span className={EVENT_STATUS_CLASS[event.status]}>
                            {EVENT_STATUS_LABELS[event.status]}
                          </span>
                        </td>
                        {canManageEvents && (
                          <td>
                            <button
                              type="button"
                              className="btn btn-ghost btn-xs"
                              onClick={() => toggleEventCompletion(event)}
                            >
                              {event.status === "completed" ? "Reabrir" : "Completar"}
                            </button>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="card calendar-reminders-card">
          <div className="calendar-section-header">
            <div>
              <h3>Recordatorios y alertas</h3>
              <p>
                {visibleReminders.length} avisos · etiqueta '{SHORT_FOLLOW_UP_CODE}' aplicada a{" "}
                {visibleReminders.filter((r) => r.isShortFollowUp).length}
              </p>
            </div>
          </div>
          {visibleReminders.length === 0 ? (
            <p className="chunk-body">No hay recordatorios para los filtros seleccionados.</p>
          ) : (
            <div className="calendar-reminder-list">
              {visibleReminders.map((reminder) => {
                const inWindow = isInShortFollowUpWindow(reminder.notifyAt);
                return (
                  <article
                    key={reminder.id}
                    className={`calendar-reminder-item ${reminder.isShortFollowUp || inWindow ? "is-short-follow-up" : ""}`}
                  >
                    <div className="calendar-reminder-top">
                      {(reminder.isShortFollowUp || inWindow) && (
                        <span className="badge badge-amber nowrap-badge">
                          {reminder.isShortFollowUp ? SHORT_FOLLOW_UP_CODE : `≤ ${SHORT_FOLLOW_UP_DAYS} d`}
                        </span>
                      )}
                      <span className={`badge ${reminder.status === "sent" ? "badge-emerald" : ""} nowrap-badge`}>
                        {REMINDER_STATUS_LABELS[reminder.status]}
                      </span>
                      <span className="badge nowrap-badge">{CHANNEL_LABELS[reminder.channel]}</span>
                    </div>
                    <strong>{reminder.title}</strong>
                    <p className="calendar-muted-line">{getEventTitle(reminder.eventId)}</p>
                    {reminder.message && <p className="calendar-reminder-msg">{reminder.message}</p>}
                    <div className="calendar-reminder-meta">
                      <span>Aviso: {formatDate(reminder.notifyAt)} · {formatRelativeDays(daysUntil(reminder.notifyAt))}</span>
                    </div>
                    {canOperateReminders && (
                      <div className="actions-row" style={{ marginTop: 10 }}>
                        {reminder.status === "pending" && (
                          <button
                            type="button"
                            className="btn btn-primary btn-xs"
                            onClick={() =>
                              updateReminder(
                                reminder.id,
                                { status: "sent", sentAt: new Date().toISOString() },
                                `Recordatorio "${reminder.title}" marcado como enviado`
                              )
                            }
                          >
                            Marcar enviado
                          </button>
                        )}
                        {reminder.status === "pending" && (
                          <button
                            type="button"
                            className="btn btn-secondary btn-xs"
                            onClick={() =>
                              updateReminder(reminder.id, { status: "snoozed" }, "Recordatorio pospuesto")
                            }
                          >
                            Posponer
                          </button>
                        )}
                        <button type="button" className="btn btn-ghost btn-xs" onClick={() => toggleShortFollowUp(reminder)}>
                          {reminder.isShortFollowUp ? `Quitar '${SHORT_FOLLOW_UP_CODE}'` : `Activar '${SHORT_FOLLOW_UP_CODE}'`}
                        </button>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export default CalendarPage;
