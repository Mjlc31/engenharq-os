// Regras de privacidade do resumo de alertas (achados do CISO na issue #22).

export type WebhookAlertInput = {
  alert_type: "LOW_STOCK" | "CA_EXPIRING" | "ASO_EXPIRING";
  severity: "CRITICAL" | "WARNING";
  alert_key: string;
  site_name: string | null;
  title: string;
  detail: string | null;
  due_date: string | null;
  days_remaining: number | null;
};

// O webhook vai para um sistema de terceiros: linhas de ASO saem sem nome nem matrícula.
export function webhookAlert(a: WebhookAlertInput) {
  const { alert_type, severity, alert_key, site_name, title, detail, due_date, days_remaining } = a;
  if (alert_type === "ASO_EXPIRING") {
    return { alert_type, severity, alert_key, site_name, title: "ASO de colaborador", detail: null, due_date, days_remaining };
  }
  return { alert_type, severity, alert_key, site_name, title, detail, due_date, days_remaining };
}

// Webhook só com https:// e com segredo de assinatura. Devolve o motivo quando não pode enviar.
export function webhookConfigProblem(url: string | undefined, secret: string | undefined): string | null {
  if (!url) return "WEBHOOK_NOT_CONFIGURED";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "WEBHOOK_URL_INVALID";
  }
  if (parsed.protocol !== "https:") return "WEBHOOK_URL_NOT_HTTPS";
  if (!secret) return "WEBHOOK_SECRET_MISSING";
  return null;
}
