import { useQuery } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';

export interface DeliveryCompliance {
  // Motivo do bloqueio por colaborador (null = liberado). Ausente enquanto carrega.
  blocks: Record<string, string | null>;
  isLoading: boolean;
  // Falha ao conferir (ex.: 4G caiu). A tela avisa; o banco continua barrando na confirmação.
  isError: boolean;
  refetch: () => void;
}

// O banco decide (public.delivery_block_reasons -> private.assert_worker_compliance, #3).
// A tela não lê ASO nem treinamento: é dado de saúde e a RLS esconde do almoxarife.
async function fetchBlockReasons(ids: string[]): Promise<Record<string, string | null>> {
  const { data, error } = await supabase.rpc('delivery_block_reasons', { p_worker_ids: ids });
  if (error) throw error;
  const blocks: Record<string, string | null> = {};
  for (const row of data ?? []) blocks[row.worker_id] = row.reason;
  return blocks;
}

// Reconfere um colaborador logo antes de subir assinatura/selfie, para não deixar arquivo
// biométrico solto no armazenamento quando a entrega vai ser recusada.
// Devolve o motivo do bloqueio, ou null se liberado ou se não deu para conferir
// (nesse caso o banco continua barrando na gravação).
export async function recheckDeliveryBlock(workerId: string): Promise<string | null> {
  try {
    const blocks = await fetchBlockReasons([workerId]);
    return blocks[workerId] ?? null;
  } catch {
    return null;
  }
}

// Confere ASO e NR de um ou mais colaboradores antes da entrega de EPI (#23).
export function useDeliveryCompliance(workerIds: (string | null | undefined)[]): DeliveryCompliance {
  const ids = [...new Set(workerIds.filter((id): id is string => Boolean(id)))].sort();

  const query = useQuery({
    queryKey: ['delivery-compliance', ids],
    enabled: ids.length > 0,
    staleTime: 60_000,
    queryFn: () => fetchBlockReasons(ids),
  });

  return {
    blocks: query.data ?? {},
    isLoading: ids.length > 0 && query.isLoading,
    isError: query.isError,
    refetch: () => { void query.refetch(); },
  };
}
