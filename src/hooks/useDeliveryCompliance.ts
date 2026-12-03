import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { deliveryBlockReason } from '../lib/compliance';

export interface DeliveryCompliance {
  // Motivo do bloqueio por colaborador (null = liberado). Ausente enquanto carrega.
  blocks: Record<string, string | null>;
  isLoading: boolean;
  // Falha ao conferir (ex.: 4G caiu). A tela avisa; o banco continua barrando na confirmação.
  isError: boolean;
  refetch: () => void;
}

// Confere ASO e NR de um ou mais colaboradores antes da entrega de EPI (#23).
export function useDeliveryCompliance(workerIds: (string | null | undefined)[]): DeliveryCompliance {
  const ids = [...new Set(workerIds.filter((id): id is string => Boolean(id)))].sort();

  const query = useQuery({
    queryKey: ['delivery-compliance', ids],
    enabled: ids.length > 0,
    staleTime: 60_000,
    queryFn: async () => {
      const [workersRes, asosRes, trainingsRes] = await Promise.all([
        supabase.from('workers').select('id, full_name, apt_for_height, apt_for_confined_space').in('id', ids).is('deleted_at', null),
        supabase.from('worker_asos').select('worker_id, valid_until').in('worker_id', ids).is('voided_at', null),
        supabase
          .from('worker_trainings')
          .select('worker_id, training_id, valid_until, completed_at, training:training_catalog(nr_code)')
          .in('worker_id', ids)
          .is('voided_at', null),
      ]);
      if (workersRes.error) throw workersRes.error;
      if (asosRes.error) throw asosRes.error;
      if (trainingsRes.error) throw trainingsRes.error;

      const today = new Date();
      const blocks: Record<string, string | null> = {};
      for (const id of ids) {
        const worker = (workersRes.data ?? []).find(w => w.id === id);
        if (!worker) {
          blocks[id] = 'Entrega bloqueada: colaborador não encontrado ou excluído.';
          continue;
        }
        blocks[id] = deliveryBlockReason(
          {
            fullName: worker.full_name,
            aptForHeight: worker.apt_for_height,
            aptForConfinedSpace: worker.apt_for_confined_space,
            asos: (asosRes.data ?? []).filter(a => a.worker_id === id),
            trainings: (trainingsRes.data ?? [])
              .filter(t => t.worker_id === id)
              .map(t => ({
                training_id: t.training_id,
                valid_until: t.valid_until,
                completed_at: t.completed_at,
                nr_code: (t.training as { nr_code: string } | null)?.nr_code ?? null,
              })),
          },
          today
        );
      }
      return blocks;
    },
  });

  return {
    blocks: query.data ?? {},
    isLoading: ids.length > 0 && query.isLoading,
    isError: query.isError,
    refetch: () => { void query.refetch(); },
  };
}
