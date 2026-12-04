-- =====================================================================================
-- Alertas automáticos (resumo diário): estoque abaixo do mínimo por obra,
-- C.A. vencendo/vencido e ASO vencendo/vencido.
-- Quem envia é a Edge Function `send-alerts` (service_role). Este arquivo cria:
--   1. public.alert_deliveries      -> registro de envios + trava de idempotência por canal/dia
--   2. public.collect_pending_alerts -> lista consolidada de alertas (só service_role)
--   3. public.claim_alert_delivery   -> reserva atômica do envio do dia (evita e-mail duplicado)
--   4. public.finish_alert_delivery  -> grava o resultado do envio
-- =====================================================================================

-- 1. Registro de envios -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.alert_deliveries (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel      text NOT NULL CHECK (channel IN ('EMAIL', 'WEBHOOK')),
  digest_date  date NOT NULL,
  status       text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'SENT', 'FAILED', 'SKIPPED')),
  alert_count  integer NOT NULL DEFAULT 0 CHECK (alert_count >= 0),
  summary      jsonb NOT NULL DEFAULT '{}'::jsonb,
  error_code   text,
  attempts     integer NOT NULL DEFAULT 1,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (channel, digest_date)
);

ALTER TABLE public.alert_deliveries ENABLE ROW LEVEL SECURITY;

-- Leitura só para governança (auditoria de envios). Escrita só pelo service_role (RLS bypass).
DROP POLICY IF EXISTS "Governança lê envios de alertas" ON public.alert_deliveries;
CREATE POLICY "Governança lê envios de alertas" ON public.alert_deliveries
  FOR SELECT TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

-- Ninguém além do service_role escreve (inclui TRUNCATE); governança só lê, filtrada pela policy.
REVOKE ALL ON public.alert_deliveries FROM anon, authenticated;
GRANT SELECT ON public.alert_deliveries TO authenticated;

DROP TRIGGER IF EXISTS set_alert_deliveries_updated_at ON public.alert_deliveries;
CREATE TRIGGER set_alert_deliveries_updated_at
  BEFORE UPDATE ON public.alert_deliveries
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. Coleta consolidada dos alertas ---------------------------------------------------
-- Regras iguais às da tela:
--   * Estoque: saldo da obra (site_inventory.quantity) <= epi_catalog.minimum_stock (> 0)
--   * C.A.: epi_catalog.ca_validity <= hoje + p_days (inclui vencidos)
--   * ASO: ASO mais recente e não anulado de colaborador ativo com valid_until <= hoje + p_days
CREATE OR REPLACE FUNCTION public.collect_pending_alerts(p_days integer DEFAULT NULL)
RETURNS TABLE (
  alert_type     text,
  severity       text,
  alert_key      text,
  site_id        uuid,
  site_name      text,
  title          text,
  detail         text,
  due_date       date,
  days_remaining integer
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_days integer;
  v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
BEGIN
  SELECT COALESCE(p_days, s.default_expiration_alert_days, 30)
    INTO v_days
    FROM public.system_settings s
   ORDER BY s.created_at
   LIMIT 1;
  v_days := LEAST(GREATEST(COALESCE(v_days, p_days, 30), 1), 180);

  -- Estoque abaixo do mínimo, por obra (inclui itens zerados ainda sem registro em site_inventory)
  RETURN QUERY
  SELECT
    'LOW_STOCK'::text,
    CASE WHEN COALESCE(si.quantity, 0) = 0 THEN 'CRITICAL' ELSE 'WARNING' END,
    'LOW_STOCK:' || cs.id || ':' || ec.id,
    cs.id,
    cs.name::text,
    ec.name::text,
    format('Saldo %s %s / mínimo %s', COALESCE(si.quantity, 0), COALESCE(ec.unit, 'un'), ec.minimum_stock),
    NULL::date,
    NULL::integer
  FROM public.epi_catalog ec
  CROSS JOIN public.construction_sites cs
  LEFT JOIN public.site_inventory si ON si.catalog_id = ec.id AND si.site_id = cs.id
  WHERE ec.deleted_at IS NULL
    AND COALESCE(ec.status, 'ACTIVE') = 'ACTIVE'
    AND cs.deleted_at IS NULL
    AND upper(coalesce(cs.status, 'ACTIVE')) = 'ACTIVE'
    AND COALESCE(ec.minimum_stock, 0) > 0
    AND COALESCE(si.quantity, 0) <= ec.minimum_stock;

  -- C.A. vencendo ou vencido (apenas EPIs ativos no catálogo, excluindo MATERIAL)
  RETURN QUERY
  SELECT
    'CA_EXPIRING'::text,
    CASE WHEN ec.ca_validity < v_today THEN 'CRITICAL' ELSE 'WARNING' END,
    'CA:' || ec.id || ':' || ec.ca_validity,
    NULL::uuid,
    NULL::text,
    ec.name::text,
    format('C.A. %s', COALESCE(ec.ca_number, 's/ nº')),
    ec.ca_validity,
    (ec.ca_validity - v_today)::integer
  FROM public.epi_catalog ec
  WHERE ec.deleted_at IS NULL
    AND COALESCE(ec.status, 'ACTIVE') = 'ACTIVE'
    AND COALESCE(ec.item_type, 'EPI') <> 'MATERIAL'
    AND ec.ca_validity IS NOT NULL
    AND ec.ca_validity <= v_today + v_days;

  -- ASO vencendo ou vencido (só o ASO mais recente de cada colaborador ativo)
  RETURN QUERY
  WITH latest AS (
    SELECT DISTINCT ON (a.worker_id) a.id, a.worker_id, a.valid_until
      FROM public.worker_asos a
     WHERE a.voided_at IS NULL
     ORDER BY a.worker_id, a.issued_at DESC, a.created_at DESC
  )
  SELECT
    'ASO_EXPIRING'::text,
    CASE WHEN l.valid_until < v_today THEN 'CRITICAL' ELSE 'WARNING' END,
    'ASO:' || l.id,
    cs.id,
    cs.name::text,
    w.full_name::text,
    format('Matrícula %s', COALESCE(w.registration_number::text, '-')),
    l.valid_until,
    (l.valid_until - v_today)::integer
  FROM latest l
  JOIN public.workers w ON w.id = l.worker_id
  LEFT JOIN public.construction_sites cs ON cs.id = w.current_site_id AND cs.deleted_at IS NULL
  WHERE w.deleted_at IS NULL
    AND w.status IN ('ACTIVE', 'VACATION')
    AND l.valid_until <= v_today + v_days;
END;
$function$;

REVOKE ALL ON FUNCTION public.collect_pending_alerts(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.collect_pending_alerts(integer) TO service_role;

-- 3. Reserva atômica do envio do dia ------------------------------------------------
-- Retorna true só para quem conseguiu reservar. Um envio FAILED (ou PENDING travado
-- há mais de 15 min) pode ser reservado de novo; SENT/SKIPPED nunca.
CREATE OR REPLACE FUNCTION public.claim_alert_delivery(p_channel text, p_digest_date date, p_alert_count integer)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO public.alert_deliveries (channel, digest_date, alert_count)
  VALUES (p_channel, p_digest_date, p_alert_count)
  ON CONFLICT (channel, digest_date) DO UPDATE
     SET status = 'PENDING',
         attempts = public.alert_deliveries.attempts + 1,
         alert_count = EXCLUDED.alert_count,
         error_code = NULL
   WHERE public.alert_deliveries.status = 'FAILED'
      OR (public.alert_deliveries.status = 'PENDING'
          AND public.alert_deliveries.updated_at < now() - interval '15 minutes')
  RETURNING id INTO v_id;

  RETURN v_id; -- NULL = já enviado ou em andamento
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_alert_delivery(text, date, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_alert_delivery(text, date, integer) TO service_role;

-- 4. Resultado do envio --------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.finish_alert_delivery(p_id uuid, p_status text, p_summary jsonb, p_error_code text DEFAULT NULL)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  UPDATE public.alert_deliveries
     SET status = p_status,
         summary = COALESCE(p_summary, '{}'::jsonb),
         error_code = p_error_code
   WHERE id = p_id
     AND p_status IN ('SENT', 'FAILED', 'SKIPPED');
$function$;

REVOKE ALL ON FUNCTION public.finish_alert_delivery(uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_alert_delivery(uuid, text, jsonb, text) TO service_role;

-- =====================================================================================
-- ROLLBACK (rodar manualmente, só se precisar desfazer):
-- SELECT cron.unschedule('engq-send-alerts-daily') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'engq-send-alerts-daily');
-- DROP FUNCTION IF EXISTS public.finish_alert_delivery(uuid, text, jsonb, text);
-- DROP FUNCTION IF EXISTS public.claim_alert_delivery(text, date, integer);
-- DROP FUNCTION IF EXISTS public.collect_pending_alerts(integer);
-- ALTER TABLE public.alert_deliveries RENAME TO alert_deliveries_rollback;  -- guarda o histórico de envios
-- =====================================================================================
