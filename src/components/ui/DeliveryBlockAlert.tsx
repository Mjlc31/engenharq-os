import { AlertTriangle, ShieldAlert } from 'lucide-react';
import { cn } from '../../lib/utils';

// Aviso de entrega de EPI barrada por ASO/NR (#23). Vermelho = bloqueado; âmbar = não deu para conferir.
export function DeliveryBlockAlert({
  reason,
  checkFailed,
  onRetry,
  compact,
  className,
}: {
  reason?: string | null;
  checkFailed?: boolean;
  onRetry?: () => void;
  compact?: boolean;
  className?: string;
}) {
  if (reason) {
    return (
      <div
        role="alert"
        className={cn(
          'flex items-start gap-3 rounded-lg border-2 border-red-500 bg-red-600/15 text-red-100',
          compact ? 'p-2.5' : 'p-4',
          className
        )}
      >
        <ShieldAlert className={cn('shrink-0 text-red-500', compact ? 'w-4 h-4 mt-0.5' : 'w-6 h-6')} />
        <div className="min-w-0">
          <p className={cn('font-bold text-red-400 uppercase tracking-wider', compact ? 'text-[11px]' : 'text-xs')}>
            Entrega de EPI bloqueada
          </p>
          <p className={cn('font-semibold', compact ? 'text-xs' : 'text-sm')}>{reason.replace(/^Entrega bloqueada:\s*/, '')}</p>
          {!compact && (
            <p className="text-xs text-red-200/80 mt-1">Regularize o ASO ou o treinamento no cadastro do colaborador. Material de obra continua liberado.</p>
          )}
        </div>
      </div>
    );
  }
  if (checkFailed) {
    return (
      <div role="status" className={cn('flex items-center gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 text-amber-200 p-3 text-xs', className)}>
        <AlertTriangle className="w-4 h-4 shrink-0 text-amber-500" />
        <span className="flex-1">Não foi possível conferir ASO e NR agora. O sistema confere de novo ao confirmar a entrega.</span>
        {onRetry && (
          <button type="button" onClick={onRetry} className="min-h-12 px-3 font-semibold text-amber-400 hover:underline">
            Tentar de novo
          </button>
        )}
      </div>
    );
  }
  return null;
}
