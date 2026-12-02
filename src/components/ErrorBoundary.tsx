import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children?: ReactNode;
  compact?: boolean;
}

interface State {
  hasError: boolean;
  error?: Error;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('Uncaught error:', error, errorInfo);
  }

  public render() {
    if (this.state.hasError) {
      const containerClass = this.props.compact
        ? 'flex flex-col items-center justify-center flex-1 min-h-[360px] bg-surface border border-border rounded-xl text-foreground p-6 text-center'
        : 'flex flex-col items-center justify-center min-h-screen bg-background text-foreground p-6 text-center';

      return (
        <div className={containerClass} role="alert">
          <div className="w-12 h-12 rounded-full bg-red-500/10 border border-red-500/30 flex items-center justify-center text-red-400 mb-4">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold mb-2">Algo inesperado aconteceu neste módulo</h1>
          <p className="text-sm text-muted mb-6 max-w-md">
            Ocorreu uma falha na renderização desta tela. Os demais módulos continuam operacionais.
          </p>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, error: undefined })}
              className="px-4 py-2 bg-surface-hover border border-border text-foreground rounded-lg hover:bg-border transition-colors text-sm font-medium cursor-pointer"
            >
              Tentar Novamente
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 bg-primary text-white rounded-lg hover:opacity-90 transition-opacity text-sm font-semibold flex items-center gap-2 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" /> Recarregar Sistema
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
