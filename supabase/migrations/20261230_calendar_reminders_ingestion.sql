-- =============================================================================
-- Tax Con Fe · Sprint 1 (Día 3)
-- Migración: calendario tributario, recordatorios (seguimiento corto 'es 4') y
--            registro de trabajos de ingesta / sincronización.
-- Compatible con PostgreSQL 15+ / Supabase. Idempotente (IF NOT EXISTS).
--
-- Ejecución en Supabase SQL Editor:
--   1) Abrir https://supabase.com/dashboard -> proyecto -> SQL Editor -> New query
--   2) Pegar este archivo completo y ejecutar (Run).
-- Ejecución por CLI (requiere supabase link previo, sin credenciales en el repo):
--   supabase db push
--   o: psql "$SUPABASE_DB_URL" -f supabase/migrations/20261230_calendar_reminders_ingestion.sql
--
-- Notas de multi-tenant / roles:
--   * Los roles del frontend son: superadmin, supervisor, ingesta, contador.
--   * Se espera que el JWT (Auth0 -> Supabase) exponga `sub`, y opcionalmente
--     `tenant_id` y rol en `app_metadata` o en un claim namespaced
--     `https://taxconfe.pe/roles` (configurable en un Auth0 Action).
--   * Si no hay claim `tenant_id`, se usa el tenant único por defecto
--     (00000000-0000-0000-0000-000000000000). Para multi-tenant real, emite
--     `tenant_id` en el JWT y escribe ese mismo UUID en cada fila.
--   * `service_role` bypassa RLS automáticamente para jobs de backend.
--   * NO incluye credenciales, URLs ni claves reales.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Tenant por defecto para despliegues de un solo estudio contable.
CREATE OR REPLACE FUNCTION public.taxconfe_default_tenant_uuid()
RETURNS uuid
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT '00000000-0000-0000-0000-000000000000'::uuid;
$$;

-- Lee tenant_id del JWT validando formato UUID para evitar errores de cast en RLS.
CREATE OR REPLACE FUNCTION public.taxconfe_current_tenant_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT CASE
    WHEN (auth.jwt() ->> 'tenant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
      THEN (auth.jwt() ->> 'tenant_id')::uuid
    ELSE public.taxconfe_default_tenant_uuid()
  END;
$$;

-- Normaliza el rol del JWT a los 4 roles de la aplicación ("" si no existe).
CREATE OR REPLACE FUNCTION public.taxconfe_role()
RETURNS text
LANGUAGE sql
STABLE
AS $$
  SELECT lower(coalesce(
    auth.jwt() #>> '{app_metadata,role}',
    auth.jwt() #>> '{user_metadata,role}',
    auth.jwt() ->> 'https://taxconfe.pe/role',
    auth.jwt() #>> '{https://taxconfe.pe/roles,0}',
    auth.jwt() ->> 'role',
    ''
  ));
$$;

CREATE OR REPLACE FUNCTION public.taxconfe_is_staff()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT public.taxconfe_role() IN ('superadmin', 'supervisor', 'ingesta');
$$;

CREATE OR REPLACE FUNCTION public.taxconfe_can_manage()
RETURNS boolean
LANGUAGE sql
STABLE
AS $$
  SELECT public.taxconfe_role() IN ('superadmin', 'ingesta');
$$;

CREATE OR REPLACE FUNCTION public.taxconfe_set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1) tax_calendar_events: obligaciones tributarias mensuales y cronogramas
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.tax_calendar_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL DEFAULT public.taxconfe_default_tenant_uuid(),
  code          text NOT NULL,
  title         text NOT NULL,
  description   text,
  period_month  date NOT NULL,                       -- Primer día del periodo tributario
  due_date      date NOT NULL,                       -- Fecha límite de presentación/pago
  due_time      time,
  authority     text NOT NULL DEFAULT 'SUNAT',
  tax_type      text NOT NULL DEFAULT 'fv_621'
    CHECK (tax_type IN ('fv_621', 'fv_617', 'igv', 'renta', 'sire', 'tribunal_fiscal', 'otro')),
  regime        text NOT NULL DEFAULT 'general'
    CHECK (regime IN ('general', 'rus', 'mype', 'no_domiciliados', 'otro')),
  status        text NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'pending', 'in_review', 'completed', 'cancelled')),
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,  -- ej. formularios, casillas, links SUNAT
  created_by    text,                                -- Auth0 sub
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT tax_calendar_events_tenant_code_period_key UNIQUE (tenant_id, code, period_month),
  CONSTRAINT tax_calendar_events_due_date_check CHECK (due_date >= period_month)
);

CREATE INDEX IF NOT EXISTS idx_tax_calendar_events_tenant_due
  ON public.tax_calendar_events (tenant_id, due_date);
CREATE INDEX IF NOT EXISTS idx_tax_calendar_events_tenant_status
  ON public.tax_calendar_events (tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_tax_calendar_events_tenant_period_type
  ON public.tax_calendar_events (tenant_id, period_month, tax_type);

DROP TRIGGER IF EXISTS trg_tax_calendar_events_updated_at ON public.tax_calendar_events;
CREATE TRIGGER trg_tax_calendar_events_updated_at
  BEFORE UPDATE ON public.tax_calendar_events
  FOR EACH ROW EXECUTE FUNCTION public.taxconfe_set_updated_at();

-- -----------------------------------------------------------------------------
-- 2) reminders: avisos por evento o usuario, con seguimiento corto 'es 4'
--    'es 4' = alerta/recordatorio corto programado a 4 días del hito tributario.
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.reminders (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT public.taxconfe_default_tenant_uuid(),
  event_id         uuid REFERENCES public.tax_calendar_events(id) ON DELETE CASCADE,
  user_id          text,                             -- NULL = recordatorio global del tenant
  title            text NOT NULL,
  message          text,
  notify_at        timestamptz NOT NULL,             -- Fecha de envío / aviso
  channel          text NOT NULL DEFAULT 'in_app'
    CHECK (channel IN ('in_app', 'email', 'whatsapp')),
  status           text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'snoozed', 'dismissed')),
  follow_up_code   text CHECK (follow_up_code = 'es 4'),
  is_short_follow_up boolean GENERATED ALWAYS AS (follow_up_code = 'es 4') STORED,
  sent_at          timestamptz,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by       text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_reminders_tenant_notify_at
  ON public.reminders (tenant_id, notify_at);
CREATE INDEX IF NOT EXISTS idx_reminders_tenant_event
  ON public.reminders (tenant_id, event_id);
CREATE INDEX IF NOT EXISTS idx_reminders_tenant_user
  ON public.reminders (tenant_id, user_id);
CREATE INDEX IF NOT EXISTS idx_reminders_tenant_short_follow_up
  ON public.reminders (tenant_id, follow_up_code)
  WHERE follow_up_code IS NOT NULL;

-- Mantiene el tenant del recordatorio alineado con el evento asociado.
CREATE OR REPLACE FUNCTION public.taxconfe_reminders_sync_tenant()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.event_id IS NOT NULL THEN
    SELECT e.tenant_id INTO NEW.tenant_id
    FROM public.tax_calendar_events e
    WHERE e.id = NEW.event_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'El evento % no existe', NEW.event_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reminders_sync_tenant ON public.reminders;
CREATE TRIGGER trg_reminders_sync_tenant
  BEFORE INSERT OR UPDATE OF event_id ON public.reminders
  FOR EACH ROW EXECUTE FUNCTION public.taxconfe_reminders_sync_tenant();

DROP TRIGGER IF EXISTS trg_reminders_updated_at ON public.reminders;
CREATE TRIGGER trg_reminders_updated_at
  BEFORE UPDATE ON public.reminders
  FOR EACH ROW EXECUTE FUNCTION public.taxconfe_set_updated_at();

-- -----------------------------------------------------------------------------
-- 3) ingestion_jobs: auditoría de sincronizaciones / cargas normativas
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.ingestion_jobs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL DEFAULT public.taxconfe_default_tenant_uuid(),
  source           text NOT NULL,                    -- sunat, el_peruano, congreso, ...
  job_type         text NOT NULL DEFAULT 'sync_official'
    CHECK (job_type IN ('sync_official', 'upload', 'import_url', 'calendar_refresh')),
  status           text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'succeeded', 'partial', 'failed')),
  documents_count  integer NOT NULL DEFAULT 0 CHECK (documents_count >= 0),
  errors_count     integer NOT NULL DEFAULT 0 CHECK (errors_count >= 0),
  error_message    text,
  triggered_by     text,                             -- Auth0 sub o 'service_role'
  started_at       timestamptz,
  finished_at      timestamptz,
  metadata         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_tenant_started
  ON public.ingestion_jobs (tenant_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_tenant_source_status
  ON public.ingestion_jobs (tenant_id, source, status);

DROP TRIGGER IF EXISTS trg_ingestion_jobs_updated_at ON public.ingestion_jobs;
CREATE TRIGGER trg_ingestion_jobs_updated_at
  BEFORE UPDATE ON public.ingestion_jobs
  FOR EACH ROW EXECUTE FUNCTION public.taxconfe_set_updated_at();

-- -----------------------------------------------------------------------------
-- Row Level Security (RLS)
--   * Lectura: mismo tenant; reminders visibles si son globales, del usuario o
--     si el lector es staff; ingestion_jobs visible solo para staff.
--   * Escritura: superadmin / ingesta en eventos y jobs; staff en reminders.
--   * contador: acceso de solo lectura a calendario y sus recordatorios.
-- -----------------------------------------------------------------------------
ALTER TABLE public.tax_calendar_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reminders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ingestion_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tax_calendar_events_select_tenant ON public.tax_calendar_events;
CREATE POLICY tax_calendar_events_select_tenant
  ON public.tax_calendar_events FOR SELECT TO authenticated
  USING (tenant_id = public.taxconfe_current_tenant_id());

DROP POLICY IF EXISTS tax_calendar_events_write_managers ON public.tax_calendar_events;
CREATE POLICY tax_calendar_events_write_managers
  ON public.tax_calendar_events FOR ALL TO authenticated
  USING (tenant_id = public.taxconfe_current_tenant_id() AND public.taxconfe_can_manage())
  WITH CHECK (tenant_id = public.taxconfe_current_tenant_id() AND public.taxconfe_can_manage());

DROP POLICY IF EXISTS reminders_select_tenant ON public.reminders;
CREATE POLICY reminders_select_tenant
  ON public.reminders FOR SELECT TO authenticated
  USING (
    tenant_id = public.taxconfe_current_tenant_id()
    AND (user_id IS NULL OR user_id = auth.jwt() ->> 'sub' OR public.taxconfe_is_staff())
  );

DROP POLICY IF EXISTS reminders_write_staff ON public.reminders;
CREATE POLICY reminders_write_staff
  ON public.reminders FOR ALL TO authenticated
  USING (tenant_id = public.taxconfe_current_tenant_id() AND public.taxconfe_is_staff())
  WITH CHECK (tenant_id = public.taxconfe_current_tenant_id() AND public.taxconfe_is_staff());

DROP POLICY IF EXISTS ingestion_jobs_select_staff ON public.ingestion_jobs;
CREATE POLICY ingestion_jobs_select_staff
  ON public.ingestion_jobs FOR SELECT TO authenticated
  USING (tenant_id = public.taxconfe_current_tenant_id() AND public.taxconfe_is_staff());

DROP POLICY IF EXISTS ingestion_jobs_write_managers ON public.ingestion_jobs;
CREATE POLICY ingestion_jobs_write_managers
  ON public.ingestion_jobs FOR ALL TO authenticated
  USING (tenant_id = public.taxconfe_current_tenant_id() AND public.taxconfe_can_manage())
  WITH CHECK (tenant_id = public.taxconfe_current_tenant_id() AND public.taxconfe_can_manage());

COMMENT ON TABLE public.tax_calendar_events IS 'Cronograma mensual de obligaciones tributarias por tenant.';
COMMENT ON TABLE public.reminders IS 'Recordatorios por evento/usuario; follow_up_code = ''es 4'' habilita seguimiento corto.';
COMMENT ON TABLE public.ingestion_jobs IS 'Auditoría de trabajos de ingesta/sincronización de fuentes oficiales.';
