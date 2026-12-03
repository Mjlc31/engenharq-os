// Edge Function: send-alerts
// Resumo diário de alertas (estoque abaixo do mínimo, C.A. e ASO vencendo).
// Chamada pelo pg_cron (ver supabase/cron/send_alerts_schedule.sql) com `Authorization: Bearer <ALERTS_CRON_SECRET>`.
//
// Variáveis: cadastre pelo painel do Supabase (Edge Functions > Secrets), nunca por
// `supabase secrets set` com o valor na linha de comando (fica no histórico do terminal).
//   ALERTS_CRON_SECRET     obrigatório  - segredo compartilhado com o agendamento
//   RESEND_API_KEY         opcional     - liga o canal e-mail
//   ALERT_FROM_EMAIL       opcional     - remetente verificado no Resend (ex.: "EngenharQ OS <alertas@seudominio.com>")
//   ALERT_WEBHOOK_URL      opcional     - liga o canal webhook (n8n, Make, gateway de WhatsApp...); só https://
//   ALERT_WEBHOOK_SECRET   obrigatório se houver webhook - assina o corpo (HMAC-SHA256 em X-EngenharQ-Signature)
//   APP_URL                opcional     - link "Abrir o EngenharQ" no e-mail
//
// Dados de ASO (nome e matrícula) só vão por e-mail aos usuários ADMIN e SAFETY_ENGINEER.
// O webhook recebe as linhas de ASO sem nome nem matrícula, e não existe lista de e-mails extras.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { z } from "npm:zod@3.22.4";
import { webhookAlert, webhookConfigProblem } from "./privacy.ts";

type AlertType = "LOW_STOCK" | "CA_EXPIRING" | "ASO_EXPIRING";

const alertRowSchema = z.object({
  alert_type: z.enum(["LOW_STOCK", "CA_EXPIRING", "ASO_EXPIRING"]),
  severity: z.enum(["CRITICAL", "WARNING"]),
  alert_key: z.string(),
  site_id: z.string().uuid().nullable(),
  site_name: z.string().nullable(),
  title: z.string(),
  detail: z.string().nullable(),
  due_date: z.string().nullable(),
  days_remaining: z.number().int().nullable(),
});
type AlertRow = z.infer<typeof alertRowSchema>;

const bodySchema = z
  .object({
    dry_run: z.boolean().optional().default(false),
    days: z.number().int().min(1).max(180).optional(),
  })
  .strict();

type Channel = "EMAIL" | "WEBHOOK";
type ChannelResult = { channel: Channel; status: "SENT" | "FAILED" | "SKIPPED" | "ALREADY_SENT" | "DISABLED"; code?: string };

// PostgREST corta em 1000 linhas por resposta; buscamos em páginas para não perder alertas.
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;

// ---------- utilitários ----------
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const fail = (status: number, code: string, message: string, requestId: string) =>
  json({ ok: false, error: { code, message }, request_id: requestId }, status);

const log = (level: "info" | "warn" | "error", event: string, data: Record<string, unknown> = {}) =>
  console[level](JSON.stringify({ level, event, fn: "send-alerts", ts: new Date().toISOString(), ...data }));

const encoder = new TextEncoder();

async function timingSafeEqual(a: string, b: string): Promise<boolean> {
  // Compara os hashes para não vazar tamanho/conteúdo por tempo de resposta
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const va = new Uint8Array(ha);
  const vb = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < va.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

const esc = (s: string | null | undefined) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const fmtDate = (iso: string | null) => (iso ? iso.split("-").reverse().join("/") : "-");

const todayBR = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

async function fetchWithTimeout(url: string, init: RequestInit, ms = 10_000): Promise<Response> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

// ---------- conteúdo ----------
const SECTION_LABEL: Record<AlertType, string> = {
  LOW_STOCK: "Estoque abaixo do mínimo",
  CA_EXPIRING: "C.A. vencendo ou vencido",
  ASO_EXPIRING: "ASO vencendo ou vencido",
};

function whenText(a: AlertRow): string {
  if (a.days_remaining === null) return "";
  if (a.days_remaining < 0) return `vencido há ${Math.abs(a.days_remaining)} dia(s)`;
  if (a.days_remaining === 0) return "vence hoje";
  return `vence em ${a.days_remaining} dia(s)`;
}

function summarize(alerts: AlertRow[]) {
  const by = (t: AlertType) => alerts.filter((a) => a.alert_type === t);
  return {
    total: alerts.length,
    critical: alerts.filter((a) => a.severity === "CRITICAL").length,
    low_stock: by("LOW_STOCK").length,
    ca_expiring: by("CA_EXPIRING").length,
    aso_expiring: by("ASO_EXPIRING").length,
  };
}

function buildEmailHtml(alerts: AlertRow[], digestDate: string, appUrl?: string): string {
  const sections = (Object.keys(SECTION_LABEL) as AlertType[])
    .map((type) => {
      const rows = alerts
        .filter((a) => a.alert_type === type)
        .sort((a, b) => (a.severity === b.severity ? (a.days_remaining ?? 0) - (b.days_remaining ?? 0) : a.severity === "CRITICAL" ? -1 : 1));
      if (!rows.length) return "";
      const trs = rows
        .map(
          (a) => `<tr>
  <td style="padding:6px 8px;border-bottom:1px solid #27272a;color:${a.severity === "CRITICAL" ? "#ef4444" : "#fbbf24"};font-weight:700">${a.severity === "CRITICAL" ? "CRÍTICO" : "ATENÇÃO"}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #27272a">${esc(a.title)}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #27272a">${esc(a.detail)}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #27272a">${esc(a.site_name ?? "-")}</td>
  <td style="padding:6px 8px;border-bottom:1px solid #27272a">${a.due_date ? `${fmtDate(a.due_date)} (${esc(whenText(a))})` : "-"}</td>
</tr>`,
        )
        .join("");
      return `<h3 style="margin:24px 0 8px;color:#fafafa">${SECTION_LABEL[type]} (${rows.length})</h3>
<table style="width:100%;border-collapse:collapse;font-size:13px;color:#fafafa">
<thead><tr style="text-align:left;color:#a1a1aa"><th style="padding:6px 8px">Nível</th><th style="padding:6px 8px">Item</th><th style="padding:6px 8px">Detalhe</th><th style="padding:6px 8px">Obra</th><th style="padding:6px 8px">Vencimento</th></tr></thead>
<tbody>${trs}</tbody></table>`;
    })
    .join("");

  const link = appUrl ? `<p style="margin-top:24px"><a href="${esc(appUrl)}" style="color:#ef4444">Abrir o EngenharQ OS</a></p>` : "";
  return `<div style="background:#09090b;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#fafafa">
<h2 style="margin:0;color:#ef4444">EngenharQ OS · Alertas de ${fmtDate(digestDate)}</h2>
<p style="color:#a1a1aa;margin:4px 0 0">Resumo automático diário. ${alerts.length} alerta(s).</p>
${sections}${link}
<p style="color:#71717a;font-size:11px;margin-top:24px">Mensagem automática. Não responda este e-mail.</p>
</div>`;
}

// ---------- handler ----------
Deno.serve(async (req: Request) => {
  const requestId = crypto.randomUUID();

  if (req.method !== "POST") return fail(405, "METHOD_NOT_ALLOWED", "Use POST.", requestId);

  const cronSecret = Deno.env.get("ALERTS_CRON_SECRET");
  if (!cronSecret) {
    log("error", "config_missing", { request_id: requestId, var: "ALERTS_CRON_SECRET" });
    return fail(503, "NOT_CONFIGURED", "Serviço de alertas não configurado.", requestId);
  }
  const auth = req.headers.get("Authorization") ?? "";
  if (!(await timingSafeEqual(auth, `Bearer ${cronSecret}`))) {
    log("warn", "unauthorized", { request_id: requestId });
    return fail(401, "UNAUTHORIZED", "Não autorizado.", requestId);
  }

  let rawBody: unknown = {};
  try {
    const text = await req.text();
    rawBody = text ? JSON.parse(text) : {};
  } catch {
    return fail(400, "INVALID_JSON", "Corpo da requisição inválido.", requestId);
  }
  const parsedBody = bodySchema.safeParse(rawBody);
  if (!parsedBody.success) return fail(400, "INVALID_INPUT", "Parâmetros inválidos.", requestId);
  const { dry_run, days } = parsedBody.data;

  const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    // 1. Coleta
    const rawAlerts: unknown[] = [];
    for (let page = 0; ; page++) {
      if (page >= MAX_PAGES) throw Object.assign(new Error("too_many_alerts"), { code: "COLLECT_TOO_MANY" });
      const { data, error: alertsErr } = await supabase
        .rpc("collect_pending_alerts", { p_days: days ?? null })
        .order("alert_type")
        .order("alert_key")
        .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
      if (alertsErr) throw Object.assign(new Error("collect_failed"), { code: "COLLECT_FAILED", cause: alertsErr.message });
      const rows = (data ?? []) as unknown[];
      rawAlerts.push(...rows);
      if (rows.length < PAGE_SIZE) break;
    }
    const parsedAlerts = z.array(alertRowSchema).safeParse(rawAlerts);
    if (!parsedAlerts.success) throw Object.assign(new Error("bad_shape"), { code: "COLLECT_INVALID_SHAPE" });
    const alerts = parsedAlerts.data;
    const summary = summarize(alerts);
    const digestDate = todayBR();

    log("info", "alerts_collected", { request_id: requestId, digest_date: digestDate, ...summary });

    if (dry_run) return json({ ok: true, dry_run: true, digest_date: digestDate, summary, alerts, request_id: requestId });
    if (alerts.length === 0) return json({ ok: true, digest_date: digestDate, summary, channels: [], request_id: requestId });

    // 2. Destinatários: só ADMIN e Engenharia SST ativos (o e-mail traz dados de ASO)
    const { data: users, error: usersErr } = await supabase
      .from("users")
      .select("email")
      .in("role", ["ADMIN", "SAFETY_ENGINEER"])
      .is("deleted_at", null);
    if (usersErr) throw Object.assign(new Error("recipients_failed"), { code: "RECIPIENTS_FAILED", cause: usersErr.message });
    const emailSchema = z.string().email();
    const recipients = [...new Set((users ?? []).map((u) => (u.email as string | null)?.toLowerCase()))]
      .filter((e): e is string => emailSchema.safeParse(e).success);

    // 3. Envio por canal, cada um com sua trava diária
    const results: ChannelResult[] = [];

    const runChannel = async (channel: Channel, enabled: boolean, send: () => Promise<void>, disabledCode?: string) => {
      if (!enabled) return results.push({ channel, status: "DISABLED", ...(disabledCode ? { code: disabledCode } : {}) });
      const { data: claimId, error: claimErr } = await supabase.rpc("claim_alert_delivery", {
        p_channel: channel,
        p_digest_date: digestDate,
        p_alert_count: alerts.length,
      });
      if (claimErr) {
        log("error", "claim_failed", { request_id: requestId, channel, cause: claimErr.message });
        return results.push({ channel, status: "FAILED", code: "CLAIM_FAILED" });
      }
      if (!claimId) return results.push({ channel, status: "ALREADY_SENT" });

      try {
        await send();
        const { error: finishErr } = await supabase.rpc("finish_alert_delivery", { p_id: claimId, p_status: "SENT", p_summary: summary });
        if (finishErr) {
          log("error", "finish_delivery_failed", { request_id: requestId, channel, status: "SENT", cause: finishErr.message });
        }
        results.push({ channel, status: "SENT" });
        log("info", "channel_sent", { request_id: requestId, channel, digest_date: digestDate });
      } catch (e) {
        const code = (e as { code?: string }).code ?? "SEND_FAILED";
        const { error: finishErr } = await supabase.rpc("finish_alert_delivery", { p_id: claimId, p_status: "FAILED", p_summary: summary, p_error_code: code });
        if (finishErr) {
          log("error", "finish_delivery_failed", { request_id: requestId, channel, status: "FAILED", cause: finishErr.message });
        }
        results.push({ channel, status: "FAILED", code });
        log("error", "channel_failed", { request_id: requestId, channel, code, cause: (e as Error).message });
      }
    };

    const resendKey = Deno.env.get("RESEND_API_KEY");
    const fromEmail = Deno.env.get("ALERT_FROM_EMAIL");
    await runChannel("EMAIL", Boolean(resendKey && fromEmail && recipients.length), async () => {
      const subject = `[EngenharQ] ${summary.total} alerta(s)${summary.critical ? ` · ${summary.critical} crítico(s)` : ""} · ${fmtDate(digestDate)}`;
      const res = await fetchWithTimeout("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${resendKey}`,
          "Idempotency-Key": `engenharq-alerts-${digestDate}`,
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [fromEmail],
          bcc: recipients,
          subject,
          html: buildEmailHtml(alerts, digestDate, Deno.env.get("APP_URL") ?? undefined),
        }),
      });
      if (!res.ok) throw Object.assign(new Error(`resend_${res.status}`), { code: `EMAIL_HTTP_${res.status}` });
    });

    const webhookUrl = Deno.env.get("ALERT_WEBHOOK_URL");
    const whSecret = Deno.env.get("ALERT_WEBHOOK_SECRET");
    const webhookProblem = webhookConfigProblem(webhookUrl, whSecret);
    if (webhookUrl && webhookProblem) log("warn", "webhook_insecure_config", { request_id: requestId, code: webhookProblem });
    await runChannel(
      "WEBHOOK",
      webhookProblem === null,
      async () => {
        const payload = JSON.stringify({
          event: "engenharq.alerts.daily_digest",
          digest_date: digestDate,
          idempotency_key: `engenharq-alerts-${digestDate}`,
          summary,
          alerts: alerts.map(webhookAlert),
        });
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "Idempotency-Key": `engenharq-alerts-${digestDate}`,
          "X-EngenharQ-Signature": `sha256=${await hmacHex(whSecret!, payload)}`,
        };
        const res = await fetchWithTimeout(webhookUrl!, { method: "POST", headers, body: payload });
        if (!res.ok) throw Object.assign(new Error(`webhook_${res.status}`), { code: `WEBHOOK_HTTP_${res.status}` });
      },
      webhookUrl ? webhookProblem ?? undefined : undefined,
    );

    const anyFailed = results.some((r) => r.status === "FAILED");
    return json({ ok: !anyFailed, digest_date: digestDate, summary, channels: results, request_id: requestId }, anyFailed ? 502 : 200);
  } catch (e) {
    const code = (e as { code?: string }).code ?? "INTERNAL_ERROR";
    log("error", "unhandled", { request_id: requestId, code, cause: (e as { cause?: string }).cause ?? (e as Error).message });
    return fail(500, code, "Falha ao processar alertas. Consulte os logs pelo request_id.", requestId);
  }
});
