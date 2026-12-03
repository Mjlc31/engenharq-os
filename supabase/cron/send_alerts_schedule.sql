-- Agenda o resumo diário de alertas (Edge Function `send-alerts`) às 08:00 de Brasília (11:00 UTC).
-- Não é migration: rode uma vez no SQL Editor do Supabase DEPOIS de:
--   1. aplicar a migration 20261126120000_alertas_automaticos.sql
--   2. publicar a função:   supabase functions deploy send-alerts --no-verify-jwt
--   3. cadastrar o segredo ALERTS_CRON_SECRET pelo painel (Edge Functions > Secrets),
--      nunca com `supabase secrets set` e o valor na linha de comando (fica no histórico).
--   4. cadastrar no Vault, pelo painel (Project Settings > Vault > Add new secret), dois segredos:
--        engq_project_url         = https://<project-ref>.supabase.co
--        engq_alerts_cron_secret  = o mesmo valor de ALERTS_CRON_SECRET
--      Não cole o segredo neste arquivo nem no SQL Editor: o histórico de consultas guarda o texto.
-- Depois rode só o bloco abaixo. O job lê os segredos do Vault, não do texto.

CREATE EXTENSION IF NOT EXISTS pg_cron;
CREATE EXTENSION IF NOT EXISTS pg_net;

-- Confere que os dois segredos existem no Vault (deve voltar 2):
SELECT count(*) FROM vault.secrets WHERE name IN ('engq_project_url', 'engq_alerts_cron_secret');

SELECT cron.unschedule('engq-send-alerts-daily')
 WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'engq-send-alerts-daily');

SELECT cron.schedule(
  'engq-send-alerts-daily',
  '0 11 * * *',
  $$
  SELECT net.http_post(
    url     := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'engq_project_url') || '/functions/v1/send-alerts',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'engq_alerts_cron_secret')
    ),
    body    := '{}'::jsonb,
    timeout_milliseconds := 30000
  );
  $$
);

-- Conferir:   SELECT * FROM cron.job_run_details ORDER BY start_time DESC LIMIT 5;
-- Envios:     SELECT * FROM public.alert_deliveries ORDER BY created_at DESC;
-- Teste sem enviar (terminal):
--   curl -X POST https://<project-ref>.supabase.co/functions/v1/send-alerts \
--     -H "Authorization: Bearer $ALERTS_CRON_SECRET" -H "Content-Type: application/json" -d '{"dry_run":true}'
