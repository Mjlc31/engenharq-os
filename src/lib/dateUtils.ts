import { format, parseISO } from 'date-fns';
import { ptBR } from 'date-fns/locale';

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Converte strings YYYY-MM-DD para Date no fuso horário local (sem recuo de -1 dia em UTC-3).
 */
export function parseDateLocal(value?: string | null): Date | null {
  if (!value) return null;
  const trimmed = value.trim();
  const match = DATE_ONLY_REGEX.exec(trimmed);
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]) - 1;
    const day = Number(match[3]);
    return new Date(year, month, day, 12, 0, 0, 0);
  }
  const parsed = parseISO(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    const fallback = new Date(trimmed);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
  }
  return parsed;
}

export function formatDateBr(value?: string | null, fallback = '-'): string {
  const d = parseDateLocal(value);
  if (!d) return fallback;
  return format(d, 'dd/MM/yyyy', { locale: ptBR });
}

export function formatDateTimeBr(value?: string | null, fallback = '-'): string {
  const d = parseDateLocal(value);
  if (!d) return fallback;
  return format(d, 'dd/MM/yyyy HH:mm', { locale: ptBR });
}

export function ymdToLocalNoonIso(ymd: string): string {
  const d = parseDateLocal(ymd);
  return (d || new Date()).toISOString();
}
