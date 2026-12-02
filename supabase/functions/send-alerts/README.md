# send-alerts — resumo diário de alertas

Todo dia às 08:00 (Brasília) envia um resumo com:

- **Estoque abaixo do mínimo** em cada obra (inclui item zerado);
- **C.A. vencendo ou vencido** (EPIs ativos, exceto MATERIAL);
- **ASO vencendo ou vencido** (ASO mais recente de colaborador ativo ou de férias).

O prazo de "vencendo" vem de `system_settings.default_expiration_alert_days` (padrão 30, entre 1 e 180).

O resumo sai por **e-mail** para todos os usuários ADMIN e SAFETY_ENGINEER (mais os e-mails extras) e, se configurado, por **webhook** assinado. Dia sem alerta não gera envio.

## Proteção contra envio duplicado

Cada canal (EMAIL, WEBHOOK) só envia **uma vez por dia**. A reserva é atômica, feita por `claim_alert_delivery` numa linha única `(channel, digest_date)` de `alert_deliveries`:

- Se o cron rodar duas vezes, ou se alguém chamar a função manualmente, o segundo envio volta como `ALREADY_SENT`.
- Envio com falha (`FAILED`) pode ser repetido. Envio travado em `PENDING` também, depois de 15 minutos.
- O e-mail (Resend) e o webhook também recebem `Idempotency-Key: engenharq-alerts-<AAAA-MM-DD>`.

## Variáveis de ambiente (Supabase → Edge Functions → Secrets)

Configure com `supabase secrets set NOME=valor` ou no painel do Supabase. **Os valores não vão para o repositório.**

| Variável | Obrigatória | Para quê |
|---|---|---|
| `ALERTS_CRON_SECRET` | sim | Segredo que o agendamento manda em `Authorization: Bearer ...`. Sem ela a função responde 503. |
| `RESEND_API_KEY` | para e-mail | Chave da conta Resend. Sem ela o canal e-mail fica `DISABLED`. |
| `ALERT_FROM_EMAIL` | para e-mail | Remetente de um domínio verificado no Resend, ex.: `EngenharQ OS <alertas@dominio>`. |
| `ALERT_EXTRA_EMAILS` | não | E-mails extras, separados por vírgula. |
| `ALERT_WEBHOOK_URL` | para webhook | URL que recebe o JSON (n8n, Make, gateway de WhatsApp). Sem ela o canal webhook fica `DISABLED`. |
| `ALERT_WEBHOOK_SECRET` | recomendada com webhook | Assina o corpo com HMAC-SHA256 no cabeçalho `X-EngenharQ-Signature: sha256=<hex>`. |
| `APP_URL` | não | Link "Abrir o EngenharQ OS" no e-mail, ex.: `https://engenharq-os.vercel.app`. |

`SUPABASE_URL` e `SUPABASE_SERVICE_ROLE_KEY` já vêm do próprio Supabase.

No **Vault** do banco (usado pelo agendamento, ver `supabase/cron/send_alerts_schedule.sql`):

- `engq_project_url`: URL do projeto;
- `engq_alerts_cron_secret`: o mesmo valor de `ALERTS_CRON_SECRET`.

## Ordem de publicação (com o orquestrador, depois do ok do Arthur)

1. Aplicar a migration `supabase/migrations/20261126120000_alertas_automaticos.sql`.
2. Definir os segredos acima.
3. Publicar: `supabase functions deploy send-alerts --no-verify-jwt`. A função faz a própria checagem por `ALERTS_CRON_SECRET`.
4. Testar sem enviar nada:
   ```bash
   curl -X POST https://<project-ref>.supabase.co/functions/v1/send-alerts \
     -H "Authorization: Bearer $ALERTS_CRON_SECRET" -H "Content-Type: application/json" \
     -d '{"dry_run":true}'
   ```
5. Rodar uma vez `supabase/cron/send_alerts_schedule.sql` no SQL Editor para criar o job `engq-send-alerts-daily`.
6. Conferir: `SELECT * FROM public.alert_deliveries ORDER BY created_at DESC;`

## Contrato da chamada

- Só aceita `POST`, com corpo JSON opcional: `{ "dry_run"?: boolean, "days"?: 1..180 }`. Qualquer campo a mais é recusado.
- Os erros vêm no formato `{ ok: false, error: { code, message }, request_id }`, sem stack trace. Os detalhes ficam no log, achados pelo `request_id`.

| HTTP | code | Quando |
|---|---|---|
| 405 | `METHOD_NOT_ALLOWED` | A chamada não usou POST. |
| 503 | `NOT_CONFIGURED` | Falta `ALERTS_CRON_SECRET`. |
| 401 | `UNAUTHORIZED` | O segredo está errado ou não foi enviado. |
| 400 | `INVALID_JSON` / `INVALID_INPUT` | O corpo é inválido. |
| 502 | (corpo com `channels`) | Algum canal falhou e pode ser repetido no mesmo dia. |
| 500 | `COLLECT_FAILED` / `RECIPIENTS_FAILED` / ... | Falha no banco. |
