// Autoteste: deno test supabase/functions/send-alerts/privacy.test.ts
import { assertEquals } from "jsr:@std/assert@1";
import { webhookAlert, webhookConfigProblem } from "./privacy.ts";

Deno.test("webhook não leva nome nem matrícula do ASO", () => {
  const out = webhookAlert({
    alert_type: "ASO_EXPIRING", severity: "CRITICAL", alert_key: "ASO:abc", site_name: "Obra A",
    title: "Fulano de Tal", detail: "Matrícula 123", due_date: "2026-12-01", days_remaining: -2,
  });
  assertEquals(out.title, "ASO de colaborador");
  assertEquals(out.detail, null);
  assertEquals(JSON.stringify(out).includes("Fulano"), false);
  assertEquals(JSON.stringify(out).includes("123"), false);
  assertEquals(out.due_date, "2026-12-01");
});

Deno.test("webhook mantém estoque e C.A. como estão", () => {
  const out = webhookAlert({
    alert_type: "CA_EXPIRING", severity: "WARNING", alert_key: "CA:x", site_name: null,
    title: "Luva", detail: "C.A. 999", due_date: "2026-12-20", days_remaining: 17,
  });
  assertEquals(out.title, "Luva");
  assertEquals(out.detail, "C.A. 999");
});

Deno.test("webhook exige https e segredo", () => {
  assertEquals(webhookConfigProblem(undefined, "s"), "WEBHOOK_NOT_CONFIGURED");
  assertEquals(webhookConfigProblem("nao-e-url", "s"), "WEBHOOK_URL_INVALID");
  assertEquals(webhookConfigProblem("http://exemplo.com/hook", "s"), "WEBHOOK_URL_NOT_HTTPS");
  assertEquals(webhookConfigProblem("https://exemplo.com/hook", undefined), "WEBHOOK_SECRET_MISSING");
  assertEquals(webhookConfigProblem("https://exemplo.com/hook", ""), "WEBHOOK_SECRET_MISSING");
  assertEquals(webhookConfigProblem("https://exemplo.com/hook", "s"), null);
});
