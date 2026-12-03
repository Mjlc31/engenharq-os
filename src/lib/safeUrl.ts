// O endereço de uma evidência vem do banco: só deixamos navegar para http ou https.
// Bloqueia javascript:, data:, vbscript: e qualquer outro esquema, inclusive com espaços ou maiúsculas.
export const isWebUrl = (value: string | null | undefined, base?: string): boolean => {
  if (!value) return false;
  try {
    const origin = base ?? (typeof window !== 'undefined' ? window.location.origin : undefined);
    const url = origin ? new URL(value, origin) : new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
};
