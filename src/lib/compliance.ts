// Pendências de conformidade. Mesma régua do ValidityBadge: vencido < 0 dias,
// vencendo de 0 a 30 dias. Usado pelo Dashboard e pelos filtros das telas de destino.
export const EXPIRING_WINDOW_DAYS = 30;

export type Validity = 'expired' | 'expiring' | 'ok';
export type StockLevel = 'out' | 'low' | 'ok';

type CatalogLike = { name: string; item_type?: string | null; ca_number?: string | null; ca_validity?: string | null; current_stock?: number | null; min_stock?: number | null; minimum_stock?: number | null };
type Dated = { valid_until: string | null };

export interface ComplianceInput {
  today: Date;
  catalogs: CatalogLike[];
  workers: { id: string; status?: string | null }[];
  asos: ({ worker_id: string } & Dated)[];
  trainings: ({ worker_id: string; training_id: string } & Dated)[];
}

export interface ComplianceSummary {
  ca: { expired: number; expiring: number; missing: number; names: string[] };
  aso: { expired: number; expiring: number; missing: number };
  trainings: { expired: number; expiring: number };
  stock: { out: number; low: number; names: string[] };
}

// 'YYYY-MM-DD' (ou ISO completo) comparado só pela data, no fuso local.
function daysUntil(date: string, today: Date): number {
  const [y, m, d] = date.slice(0, 10).split('-').map(Number);
  const target = new Date(y, m - 1, d).getTime();
  const base = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  return Math.round((target - base) / 86_400_000);
}

export function classifyValidity(date: string | null | undefined, today: Date): Validity | null {
  if (!date) return null;
  const days = daysUntil(date, today);
  if (days < 0) return 'expired';
  if (days <= EXPIRING_WINDOW_DAYS) return 'expiring';
  return 'ok';
}

// CA só vale para EPI (material e ferramenta não têm). EPI sem número ou sem validade é pendência.
export function caPending(item: CatalogLike, today: Date): 'expired' | 'expiring' | 'missing' | null {
  if ((item.item_type ?? 'EPI') !== 'EPI') return null;
  if (!item.ca_number || !item.ca_validity) return 'missing';
  const v = classifyValidity(item.ca_validity, today);
  return v === 'ok' ? null : v;
}

// Só o registro mais recente vale: um ASO antigo vencido não conta se já existe um novo.
export function latestBy<T extends Dated>(rows: T[], keyOf: (row: T) => string): T[] {
  const latest = new Map<string, T>();
  for (const row of rows) {
    if (!row.valid_until) continue;
    const key = keyOf(row);
    const current = latest.get(key);
    if (!current || row.valid_until > (current.valid_until as string)) latest.set(key, row);
  }
  return [...latest.values()];
}

// Sem mínimo cadastrado não existe "abaixo do mínimo": só esgotado conta.
export function stockLevel(item: CatalogLike): StockLevel {
  const qty = item.current_stock ?? 0;
  if (qty <= 0) return 'out';
  const min = item.minimum_stock ?? item.min_stock;
  if (min != null && qty <= min) return 'low';
  return 'ok';
}

export function isActiveWorker(status?: string | null): boolean {
  const st = (status || 'ACTIVE').toUpperCase();
  return st === 'ACTIVE' || st === 'ATIVO';
}

export function activeWorkerIds(workers: { id: string; status?: string | null }[]): Set<string> {
  return new Set(workers.filter(w => isActiveWorker(w.status)).map(w => w.id));
}

export function computeCompliance({ today, catalogs, workers, asos, trainings }: ComplianceInput): ComplianceSummary {
  const activeIds = activeWorkerIds(workers);

  const ca = { expired: 0, expiring: 0, missing: 0, names: [] as string[] };
  const stock = { out: 0, low: 0, names: [] as string[] };
  for (const item of catalogs) {
    const v = caPending(item, today);
    if (v) {
      ca[v] += 1;
      ca.names.push(item.name);
    }
    const level = stockLevel(item);
    if (level !== 'ok') {
      stock[level] += 1;
      stock.names.push(item.name);
    }
  }

  const aso = { expired: 0, expiring: 0, missing: 0 };
  const latestAso = new Map(latestBy(asos.filter(a => activeIds.has(a.worker_id)), a => a.worker_id).map(a => [a.worker_id, a]));
  for (const id of activeIds) {
    const record = latestAso.get(id);
    if (!record) { aso.missing += 1; continue; }
    const v = classifyValidity(record.valid_until, today);
    if (v === 'expired' || v === 'expiring') aso[v] += 1;
  }

  const training = { expired: 0, expiring: 0 };
  for (const record of latestBy(trainings.filter(t => activeIds.has(t.worker_id)), t => `${t.worker_id}:${t.training_id}`)) {
    const v = classifyValidity(record.valid_until, today);
    if (v === 'expired' || v === 'expiring') training[v] += 1;
  }

  return { ca, aso, trainings: training, stock };
}

// Saldo por item numa obra (a entrega e a transferência debitam a obra, não o total do catálogo).
export function siteStockMap(
  rows: { catalog_id: string; quantity: number | null; site_id?: string | null }[],
  siteId?: string | null
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const r of rows) {
    if (siteId && r.site_id !== siteId) continue;
    map[r.catalog_id] = (map[r.catalog_id] ?? 0) + (r.quantity ?? 0);
  }
  return map;
}

// ---------------------------------------------------------------------------
// Bloqueio de entrega por ASO/NR (#23). Espelha private.assert_worker_compliance (#3):
// a tela avisa antes, o banco tem a palavra final. As frases são as mesmas do banco.
// ---------------------------------------------------------------------------

// Só MATERIAL sai sem conferir ASO/NR. EPI e FERRAMENTA bloqueiam (item_type <> 'MATERIAL' no banco).
export function requiresWorkerCompliance(itemType?: string | null): boolean {
  return (itemType ?? 'EPI') !== 'MATERIAL';
}

export interface WorkerComplianceRecords {
  fullName?: string | null;
  aptForHeight?: boolean | null;
  aptForConfinedSpace?: boolean | null;
  asos: { valid_until: string | null }[];
  trainings: { training_id: string; nr_code: string | null; valid_until: string | null; completed_at?: string | null }[];
}

// 'YYYY-MM-DD' -> 'DD/MM/AAAA' sem passar por Date (evita virar o dia por fuso).
export function formatYmdBr(date: string): string {
  const [y, m, d] = date.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

const nrDigits = (code: string | null) => (code ?? '').replace(/\D/g, '');

// Motivo do bloqueio, ou null quando a entrega de EPI está liberada.
export function deliveryBlockReason(rec: WorkerComplianceRecords, today: Date): string | null {
  // ASO: vale o mais recente (maior validade).
  const aso = rec.asos.filter(a => a.valid_until).sort((a, b) => (b.valid_until as string).localeCompare(a.valid_until as string))[0];
  if (!aso) return `Entrega bloqueada: ${rec.fullName || 'colaborador'} não tem ASO válido cadastrado.`;
  if (classifyValidity(aso.valid_until, today) === 'expired') {
    return `Entrega bloqueada: ASO vencido em ${formatYmdBr(aso.valid_until as string)}.`;
  }

  // Treinamentos: o mais recente de cada NR (por conclusão, depois validade); o que venceu primeiro bloqueia.
  const latest = new Map<string, WorkerComplianceRecords['trainings'][number]>();
  for (const t of rec.trainings) {
    const cur = latest.get(t.training_id);
    if (!cur) { latest.set(t.training_id, t); continue; }
    const byDone = (t.completed_at ?? '').localeCompare(cur.completed_at ?? '');
    if (byDone > 0 || (byDone === 0 && (t.valid_until ?? '') > (cur.valid_until ?? ''))) latest.set(t.training_id, t);
  }
  const expired = [...latest.values()]
    .filter(t => t.valid_until && classifyValidity(t.valid_until, today) === 'expired')
    .sort((a, b) => (a.valid_until as string).localeCompare(b.valid_until as string))[0];
  if (expired) {
    return `Entrega bloqueada: treinamento ${expired.nr_code || 'NR'} vencido em ${formatYmdBr(expired.valid_until as string)}.`;
  }

  // NR exigida pela aptidão marcada no cadastro.
  if (rec.aptForHeight && !rec.trainings.some(t => nrDigits(t.nr_code) === '35')) {
    return 'Entrega bloqueada: colaborador apto para altura sem treinamento NR-35 registrado.';
  }
  if (rec.aptForConfinedSpace && !rec.trainings.some(t => nrDigits(t.nr_code) === '33')) {
    return 'Entrega bloqueada: colaborador apto para espaço confinado sem treinamento NR-33 registrado.';
  }
  return null;
}

// Erro de bloqueio vindo do banco (RPC ou trigger): mostra a frase como veio.
export function complianceErrorMessage(err: unknown): string | null {
  const msg = (err as { message?: string } | null)?.message ?? '';
  return msg.includes('Entrega bloqueada') ? msg : null;
}
