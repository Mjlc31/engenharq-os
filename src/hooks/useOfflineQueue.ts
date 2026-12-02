import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';

export interface QueuedAction {
  id: string;
  type: 'ASSIGN_EPI' | 'RETURN_EPI';
  payload: Record<string, unknown>;
  timestamp: number;
}

const STORAGE_KEY = 'offline_queue';

function readStoredQueue(): QueuedAction[] {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (!saved) return [];
    const parsed = JSON.parse(saved);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.warn('Falha ao ler fila offline:', err);
    return [];
  }
}

export function useOfflineQueue() {
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [queue, setQueue] = useState<QueuedAction[]>(() => readStoredQueue());
  const [isSyncing, setIsSyncing] = useState(false);
  const syncingRef = useRef(false);

  const persistQueue = useCallback((nextQueue: QueuedAction[]) => {
    setQueue(nextQueue);
    try {
      if (nextQueue.length === 0) {
        localStorage.removeItem(STORAGE_KEY);
      } else {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(nextQueue));
      }
    } catch (err) {
      console.warn('Falha ao persistir fila offline:', err);
    }
  }, []);

  const flushQueue = useCallback(async () => {
    if (syncingRef.current || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    const currentQueue = readStoredQueue();
    if (currentQueue.length === 0) return;

    const { data: sessionData } = await supabase.auth.getSession();
    if (!sessionData?.session) return;

    syncingRef.current = true;
    setIsSyncing(true);
    const remaining: QueuedAction[] = [];

    try {
      for (const item of currentQueue) {
        try {
          if (item.type === 'ASSIGN_EPI') {
            const p = item.payload as {
              worker_id?: string;
              catalog_id?: string;
              quantity?: number;
              signature_url?: string;
              selfie_url?: string;
            };
            if (!p.worker_id || !p.catalog_id || (!p.signature_url && !p.selfie_url)) {
              // Item legado inválido: descarta para não travar a fila
              continue;
            }
            const { error } = await supabase.rpc('assign_epi', {
              p_worker_id: p.worker_id,
              p_catalog_id: p.catalog_id,
              p_quantity: p.quantity || 1,
              p_signature_url: p.signature_url,
              p_selfie_url: p.selfie_url
            });
            if (error) throw error;
          } else if (item.type === 'RETURN_EPI') {
            const p = item.payload as {
              assignment_id?: string;
              condition?: string;
              return_signature_url?: string;
              return_notes?: string;
            };
            if (!p.assignment_id || !p.return_signature_url) {
              continue;
            }
            const { error } = await supabase.rpc('return_epi', {
              p_assignment_id: p.assignment_id,
              p_condition: p.condition || 'GOOD',
              p_return_signature_url: p.return_signature_url,
              p_return_notes: p.return_notes
            });
            if (error) throw error;
          }
        } catch (err) {
          console.warn('Falha ao sincronizar item da fila offline:', item.id, err);
          remaining.push(item);
        }
      }
      persistQueue(remaining);
    } finally {
      syncingRef.current = false;
      setIsSyncing(false);
    }
  }, [persistQueue]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      void flushQueue();
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    if (navigator.onLine) {
      void flushQueue();
    }

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [flushQueue]);

  const addToQueue = useCallback((action: Omit<QueuedAction, 'id' | 'timestamp'>) => {
    const newAction: QueuedAction = {
      ...action,
      id: crypto.randomUUID(),
      timestamp: Date.now()
    };
    persistQueue([...readStoredQueue(), newAction]);
  }, [persistQueue]);

  const removeFromQueue = useCallback((id: string) => {
    persistQueue(readStoredQueue().filter(q => q.id !== id));
  }, [persistQueue]);

  const clearQueue = useCallback(() => {
    persistQueue([]);
  }, [persistQueue]);

  return {
    isOnline,
    isSyncing,
    queue,
    addToQueue,
    removeFromQueue,
    clearQueue,
    flushQueue
  };
}
