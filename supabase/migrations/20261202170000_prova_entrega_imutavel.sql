-- Issue #2 · Prova de entrega NR-6 imutável e evidência própria para devolução/extravio.
--
-- O que muda:
-- 1. Nova coluna epi_assignments.return_selfie_url: foto da devolução/extravio.
--    A selfie da entrega (audit_selfie_url) nunca mais é usada para isso.
-- 2. Trigger BEFORE UPDATE trg_lock_assignment_evidence (private.lock_assignment_evidence):
--    - assigned_at, ca_number e unit_price_at_delivery: nunca mudam depois da criação.
--    - digital_signature_url, audit_selfie_url e generated_pdf_url: podem ser preenchidos
--      uma única vez quando estão vazios (cautela legada assinada depois, em WorkerProfile),
--      mas nunca trocados nem apagados.
--    - return_signature_url e return_selfie_url: mesma regra (preenche uma vez, depois trava).
--    Erro operacional se corrige com estorno (deleted_at) e nova entrega.
-- 3. register_epi_loss_atomic passa a gravar a foto do extravio em return_selfie_url.
--    Corpo copiado de produção em 02/12/2026 (pg_get_functiondef); só a linha da foto mudou.
--
-- Fora do escopo: os 3 extravios já registrados podem ter tido a selfie da entrega
-- sobrescrita antes desta trava; não há como recuperar o valor antigo pelo banco.

-- 1. Coluna da evidência fotográfica da devolução/extravio
ALTER TABLE public.epi_assignments
  ADD COLUMN IF NOT EXISTS return_selfie_url text;

COMMENT ON COLUMN public.epi_assignments.return_selfie_url IS
  'Foto de evidência da devolução ou do extravio. Nunca reaproveitar audit_selfie_url (prova da entrega).';

-- 2. Trava da prova de entrega
CREATE OR REPLACE FUNCTION private.lock_assignment_evidence()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.assigned_at IS DISTINCT FROM OLD.assigned_at
     OR NEW.ca_number IS DISTINCT FROM OLD.ca_number
     OR NEW.unit_price_at_delivery IS DISTINCT FROM OLD.unit_price_at_delivery THEN
    RAISE EXCEPTION 'NR-6: data, CA e preço da entrega não podem ser alterados. Estorne e registre de novo.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- Evidência: só pode ser preenchida quando estava vazia; depois disso é imutável.
  IF (NULLIF(btrim(OLD.digital_signature_url), '') IS NOT NULL
        AND NEW.digital_signature_url IS DISTINCT FROM OLD.digital_signature_url)
     OR (NULLIF(btrim(OLD.audit_selfie_url), '') IS NOT NULL
        AND NEW.audit_selfie_url IS DISTINCT FROM OLD.audit_selfie_url)
     OR (NULLIF(btrim(OLD.generated_pdf_url), '') IS NOT NULL
        AND NEW.generated_pdf_url IS DISTINCT FROM OLD.generated_pdf_url) THEN
    RAISE EXCEPTION 'NR-6: a assinatura, a selfie e a ficha em PDF da entrega não podem ser alteradas. Erro se corrige com estorno.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF (NULLIF(btrim(OLD.return_signature_url), '') IS NOT NULL
        AND NEW.return_signature_url IS DISTINCT FROM OLD.return_signature_url)
     OR (NULLIF(btrim(OLD.return_selfie_url), '') IS NOT NULL
        AND NEW.return_selfie_url IS DISTINCT FROM OLD.return_selfie_url) THEN
    RAISE EXCEPTION 'NR-6: a assinatura e a foto da devolução não podem ser alteradas depois de registradas.'
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.lock_assignment_evidence() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_lock_assignment_evidence ON public.epi_assignments;
CREATE TRIGGER trg_lock_assignment_evidence
  BEFORE UPDATE ON public.epi_assignments
  FOR EACH ROW EXECUTE FUNCTION private.lock_assignment_evidence();

-- 3. Extravio grava a foto na coluna da devolução (antes sobrescrevia audit_selfie_url)
CREATE OR REPLACE FUNCTION public.register_epi_loss_atomic(p_assignment_id uuid, p_reason text, p_observations text DEFAULT NULL::text, p_signature_url text DEFAULT NULL::text, p_selfie_url text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor RECORD;
  v_assignment RECORD;
  v_cat_name text;
  v_disc_id uuid;
  v_esc_name text;
  v_esc_reason text;
  v_esc_obs text;
BEGIN
  SELECT * INTO v_actor FROM private.assert_operator_permission('operacoes', 'entregas');

  IF NULLIF(btrim(p_signature_url), '') IS NULL AND NULLIF(btrim(p_selfie_url), '') IS NULL THEN
    RAISE EXCEPTION 'Registro de extravio exige assinatura ou evidência fotográfica.';
  END IF;

  SELECT * INTO v_assignment
  FROM public.epi_assignments
  WHERE id = p_assignment_id
    AND returned_at IS NULL
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cautela não encontrada ou já devolvida/extravio já registrado.';
  END IF;

  SELECT name INTO v_cat_name FROM public.epi_catalog WHERE id = v_assignment.catalog_id;

  UPDATE public.epi_assignments
  SET returned_at = NOW(),
      condition_on_return = 'LOST',
      return_signature_url = COALESCE(NULLIF(btrim(p_signature_url), ''), return_signature_url),
      return_selfie_url = COALESCE(NULLIF(btrim(p_selfie_url), ''), return_selfie_url),
      return_notes = NULLIF(btrim(p_observations), '')
  WHERE id = p_assignment_id;

  v_esc_name := replace(replace(replace(COALESCE(v_cat_name, 'EPI'), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
  v_esc_reason := replace(replace(replace(COALESCE(NULLIF(btrim(p_reason), ''), 'Não especificado'), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');
  v_esc_obs := replace(replace(replace(COALESCE(NULLIF(btrim(p_observations), ''), '-'), '&', '&amp;'), '<', '&lt;'), '>', '&gt;');

  INSERT INTO public.disciplinary_records (
    worker_id, type, title, content_html, applied_by, applied_by_id, applied_at, pdf_url
  ) VALUES (
    v_assignment.worker_id,
    'ORIENTACAO_SEGURANCA'::disciplinary_type,
    'Termo de Extravio / Perda de EPI - ' || COALESCE(v_cat_name, 'Equipamento'),
    '<p>O colaborador declarou o extravio/perda do equipamento <strong>' || v_esc_name || '</strong> (' || v_esc_reason || '). Observações: ' || v_esc_obs || '.</p>',
    v_actor.actor_name,
    v_actor.actor_id,
    NOW(),
    COALESCE(NULLIF(btrim(p_selfie_url), ''), NULLIF(btrim(p_signature_url), ''))
  )
  RETURNING id INTO v_disc_id;

  RETURN v_disc_id;
END;
$function$;

REVOKE EXECUTE ON FUNCTION public.register_epi_loss_atomic(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_epi_loss_atomic(uuid, text, text, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- TESTE (rodar à parte, depois de aplicar; tudo é desfeito no final).
-- Usa uma cautela ativa com prova. Simula a devolução com UPDATE direto porque
-- return_epi exige usuário logado (auth.uid) e o SQL editor não tem.
-- Resultado esperado: termina com ERROR "ROLLBACK_TESTE: ok ..." e nada fica gravado.
-- ---------------------------------------------------------------------------
-- DO $teste$
-- DECLARE
--   v_id uuid;
--   v_sig text;
--   v_ok boolean;
-- BEGIN
--   SELECT id, digital_signature_url INTO v_id, v_sig
--   FROM public.epi_assignments
--   WHERE deleted_at IS NULL AND returned_at IS NULL
--     AND NULLIF(btrim(audit_selfie_url), '') IS NOT NULL
--   LIMIT 1;
--   IF v_id IS NULL THEN
--     RAISE EXCEPTION 'ROLLBACK_TESTE: sem cautela ativa com selfie para testar';
--   END IF;
--
--   -- a) trocar a selfie da entrega é recusado
--   v_ok := false;
--   BEGIN
--     UPDATE public.epi_assignments SET audit_selfie_url = 'x/outra.jpg' WHERE id = v_id;
--   EXCEPTION WHEN check_violation THEN v_ok := true;
--   END;
--   IF NOT v_ok THEN RAISE EXCEPTION 'FALHOU: selfie da entrega foi alterada'; END IF;
--
--   -- b) apagar a selfie também é recusado
--   v_ok := false;
--   BEGIN
--     UPDATE public.epi_assignments SET audit_selfie_url = NULL WHERE id = v_id;
--   EXCEPTION WHEN check_violation THEN v_ok := true;
--   END;
--   IF NOT v_ok THEN RAISE EXCEPTION 'FALHOU: selfie da entrega foi apagada'; END IF;
--
--   -- c) mudar data, CA ou preço é recusado
--   v_ok := false;
--   BEGIN
--     UPDATE public.epi_assignments SET assigned_at = assigned_at - interval '1 day' WHERE id = v_id;
--   EXCEPTION WHEN check_violation THEN v_ok := true;
--   END;
--   IF NOT v_ok THEN RAISE EXCEPTION 'FALHOU: data da entrega foi alterada'; END IF;
--
--   v_ok := false;
--   BEGIN
--     UPDATE public.epi_assignments SET unit_price_at_delivery = COALESCE(unit_price_at_delivery, 0) + 1 WHERE id = v_id;
--   EXCEPTION WHEN check_violation THEN v_ok := true;
--   END;
--   IF NOT v_ok THEN RAISE EXCEPTION 'FALHOU: preço da entrega foi alterado'; END IF;
--
--   -- d) devolução funciona e grava nas colunas próprias
--   UPDATE public.epi_assignments
--   SET returned_at = now(), condition_on_return = 'DAMAGED',
--       return_signature_url = 'teste/devolucao.png', return_selfie_url = 'teste/devolucao.jpg'
--   WHERE id = v_id;
--   PERFORM 1 FROM public.epi_assignments
--   WHERE id = v_id AND returned_at IS NOT NULL
--     AND return_selfie_url = 'teste/devolucao.jpg'
--     AND digital_signature_url IS NOT DISTINCT FROM v_sig;
--   IF NOT FOUND THEN RAISE EXCEPTION 'FALHOU: devolução não gravou ou mexeu na prova da entrega'; END IF;
--
--   -- e) assinatura da devolução já registrada também trava
--   v_ok := false;
--   BEGIN
--     UPDATE public.epi_assignments SET return_signature_url = 'teste/outra.png' WHERE id = v_id;
--   EXCEPTION WHEN check_violation THEN v_ok := true;
--   END;
--   IF NOT v_ok THEN RAISE EXCEPTION 'FALHOU: assinatura da devolução foi alterada'; END IF;
--
--   RAISE EXCEPTION 'ROLLBACK_TESTE: ok, prova imutável e devolução funcionando';
-- END
-- $teste$;

-- ---------------------------------------------------------------------------
-- ROLLBACK (manual, só se precisar desfazer):
-- DROP TRIGGER IF EXISTS trg_lock_assignment_evidence ON public.epi_assignments;
-- DROP FUNCTION IF EXISTS private.lock_assignment_evidence();
-- Volte register_epi_loss_atomic ao corpo anterior (mesmo texto acima, trocando a linha
--   return_selfie_url = COALESCE(NULLIF(btrim(p_selfie_url), ''), return_selfie_url),
-- por
--   audit_selfie_url = COALESCE(NULLIF(btrim(p_selfie_url), ''), audit_selfie_url),
-- ). A coluna return_selfie_url pode ficar (é só uma coluna vazia a mais); não apague dados.
-- ---------------------------------------------------------------------------
