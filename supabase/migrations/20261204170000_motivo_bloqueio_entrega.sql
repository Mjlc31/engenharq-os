-- Issue #23 (PR #29): motivo do bloqueio de entrega de EPI, sem expor ASO nem treinamento.
--
-- Por quê: as telas de entrega (Scanner, KDS, Operações) precisam saber se o colaborador
-- pode receber EPI. O almoxarife não lê worker_asos (dado de saúde, LGPD) nem
-- worker_trainings pela RLS, e a RLS devolve lista vazia, não erro: a tela travava todo
-- mundo como "sem ASO". Esta função devolve só o motivo (ou NULL = liberado).
--
-- A regra é uma só: reaproveita private.assert_worker_compliance, criada pela migration
-- 20261203120000_bloqueio_entrega_aso_nr.sql (#3, PR #26). APLICAR DEPOIS DELA.
-- Até lá a chamada falha e a tela mostra o aviso âmbar "não foi possível conferir", sem travar.
--
-- Sem escrita: só leitura. Exige a mesma permissão das entregas (operacoes.entregas).
-- Máximo de 200 colaboradores por chamada.

CREATE OR REPLACE FUNCTION public.delivery_block_reasons(p_worker_ids uuid[])
RETURNS TABLE (worker_id uuid, reason text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_id uuid;
BEGIN
  PERFORM * FROM private.assert_operator_permission('operacoes', 'entregas');
  IF cardinality(p_worker_ids) > 200 THEN
    RAISE EXCEPTION 'Máximo de 200 colaboradores por consulta.';
  END IF;
  FOREACH v_id IN ARRAY COALESCE(p_worker_ids, '{}'::uuid[]) LOOP
    worker_id := v_id;
    reason := NULL;
    BEGIN
      PERFORM private.assert_worker_compliance(v_id);
    EXCEPTION WHEN check_violation THEN
      reason := SQLERRM;
    END;
    RETURN NEXT;
  END LOOP;
END;
$function$;

REVOKE ALL ON FUNCTION public.delivery_block_reasons(uuid[]) FROM PUBLIC;
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION public.delivery_block_reasons(uuid[]) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    GRANT EXECUTE ON FUNCTION public.delivery_block_reasons(uuid[]) TO authenticated;
  END IF;
END
$grants$;

COMMENT ON FUNCTION public.delivery_block_reasons(uuid[]) IS
  'Issue #23: devolve, por colaborador, o motivo do bloqueio de entrega de EPI (NULL = liberado). Não expõe ASO nem treinamento.';

-- ROLLBACK:
-- DROP FUNCTION IF EXISTS public.delivery_block_reasons(uuid[]);
