-- Issue #3 · Bloquear entrega de EPI para colaborador com ASO ou NR obrigatória vencida.
-- Decisão do Arthur em 02/12/2026: opção (a), bloqueia no banco.
--
-- O que muda:
-- 1. Nova função private.assert_worker_compliance(p_worker_id uuid). Ela dá erro quando:
--    - o colaborador não existe ou foi excluído (deleted_at);
--    - não tem ASO válido: nenhum ASO ativo (voided_at IS NULL) ou o mais recente
--      (maior valid_until) vence antes de hoje;
--    - algum treinamento NR (o mais recente de cada training_id, voided_at IS NULL)
--      vence antes de hoje;
--    - está marcado apto para altura (apt_for_height) sem NR-35 registrada, ou apto
--      para espaço confinado (apt_for_confined_space) sem NR-33 registrada.
--    "Hoje" é a data de Brasília, não a de UTC: depois das 21h o servidor já está no
--    dia seguinte e bloquearia um ASO que ainda vale até meia-noite.
--    O ASO vale até o fim do dia de valid_until.
-- 2. assign_epi, complete_almoxarifado_order e replace_epi_atomic chamam a função
--    antes de gravar a entrega, só quando o item não é MATERIAL.
--    bulk_assign_epis não muda: ela já entrega chamando assign_epi, então herda o bloqueio.
--    Corpos copiados de produção em 03/12/2026 (pg_get_functiondef); só entram as
--    linhas marcadas com "#3".
-- 3. Como o erro acontece antes do INSERT na mesma transação, nada é baixado do
--    estoque nem gravado no Kardex quando a entrega é recusada.
-- 4. Gatilho BEFORE INSERT em epi_assignments (trg_assert_worker_compliance): a trava
--    vale para QUALQUER gravação de entrega, inclusive Scanner e Operações, que hoje
--    gravam direto na tabela, a fila offline e a API. O nome começa por "trg_a" para
--    rodar antes do gatilho de estoque (Postgres roda em ordem alfabética).
-- 5. Gatilho em epi_catalog (trg_guard_item_type): só Administrador ou Engenharia SST
--    reclassificam um item como MATERIAL. Sem isso, o almoxarife trocaria o tipo,
--    entregaria sem a trava e voltaria o tipo.
-- 6. ASO demissional não conta como ASO válido para receber EPI.
--
-- Atenção para a operação: em 03/12/2026 os 3 colaboradores ativos estão sem ASO
-- cadastrado. Depois de aplicar, nenhum deles recebe EPI até o ASO ser lançado.

CREATE OR REPLACE FUNCTION private.assert_worker_compliance(p_worker_id uuid)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_worker record;
  v_aso_until date;
  v_nr text;
  v_nr_until date;
BEGIN
  SELECT id, apt_for_height, apt_for_confined_space
  INTO v_worker
  FROM public.workers
  WHERE id = p_worker_id AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Entrega bloqueada: colaborador não encontrado ou excluído.'
      USING ERRCODE = 'check_violation';
  END IF;

  -- ASO: vale o mais recente que não foi anulado.
  SELECT a.valid_until INTO v_aso_until
  FROM public.worker_asos a
  WHERE a.worker_id = p_worker_id AND a.voided_at IS NULL
    AND a.type <> 'DEMISSIONAL'::public.aso_type
  ORDER BY a.valid_until DESC NULLS LAST
  LIMIT 1;

  IF NOT FOUND OR v_aso_until IS NULL THEN
    RAISE EXCEPTION 'Entrega bloqueada: colaborador sem ASO válido cadastrado.'
      USING ERRCODE = 'check_violation';
  END IF;
  IF v_aso_until < v_today THEN
    RAISE EXCEPTION 'Entrega bloqueada: ASO vencido em %.', to_char(v_aso_until, 'DD/MM/YYYY')
      USING ERRCODE = 'check_violation';
  END IF;

  -- Treinamentos: o mais recente de cada NR; o primeiro vencido bloqueia.
  SELECT c.nr_code, t.valid_until INTO v_nr, v_nr_until
  FROM (
    SELECT DISTINCT ON (wt.training_id) wt.training_id, wt.valid_until
    FROM public.worker_trainings wt
    WHERE wt.worker_id = p_worker_id AND wt.voided_at IS NULL
    ORDER BY wt.training_id, wt.completed_at DESC NULLS LAST, wt.valid_until DESC NULLS LAST
  ) t
  JOIN public.training_catalog c ON c.id = t.training_id
  WHERE t.valid_until < v_today
  ORDER BY t.valid_until
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'Entrega bloqueada: treinamento % vencido em %.', v_nr, to_char(v_nr_until, 'DD/MM/YYYY')
      USING ERRCODE = 'check_violation';
  END IF;

  -- NR exigida pela função do colaborador.
  IF v_worker.apt_for_height AND NOT EXISTS (
    SELECT 1 FROM public.worker_trainings wt
    JOIN public.training_catalog c ON c.id = wt.training_id
    WHERE wt.worker_id = p_worker_id AND wt.voided_at IS NULL
      AND regexp_replace(c.nr_code, '\D', '', 'g') = '35'
  ) THEN
    RAISE EXCEPTION 'Entrega bloqueada: colaborador apto para altura sem treinamento NR-35 registrado.'
      USING ERRCODE = 'check_violation';
  END IF;

  IF v_worker.apt_for_confined_space AND NOT EXISTS (
    SELECT 1 FROM public.worker_trainings wt
    JOIN public.training_catalog c ON c.id = wt.training_id
    WHERE wt.worker_id = p_worker_id AND wt.voided_at IS NULL
      AND regexp_replace(c.nr_code, '\D', '', 'g') = '33'
  ) THEN
    RAISE EXCEPTION 'Entrega bloqueada: colaborador apto para espaço confinado sem treinamento NR-33 registrado.'
      USING ERRCODE = 'check_violation';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.assert_worker_compliance(uuid) FROM PUBLIC;
DO $grants$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.assert_worker_compliance(uuid) FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.assert_worker_compliance(uuid) FROM authenticated;
  END IF;
END
$grants$;

COMMENT ON FUNCTION private.assert_worker_compliance(uuid) IS
  'Issue #3: dá erro se o colaborador estiver sem ASO válido ou com NR obrigatória vencida. Usada pelas RPCs de entrega de EPI (não de MATERIAL).';

-- 4. Gatilho: a trava vale para qualquer INSERT de entrega (telas, RPCs, fila offline, API).
CREATE OR REPLACE FUNCTION private.guard_assignment_compliance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF COALESCE((SELECT item_type FROM public.epi_catalog WHERE id = NEW.catalog_id), 'EPI') <> 'MATERIAL' THEN
    PERFORM private.assert_worker_compliance(NEW.worker_id);
  END IF;
  RETURN NEW;
END;
$function$;

-- 5. Gatilho: só ADMIN ou SAFETY_ENGINEER reclassificam um item como MATERIAL.
--    Sem usuário logado (auth.uid() nulo: migration, service role) passa.
CREATE OR REPLACE FUNCTION private.guard_item_type()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF OLD.item_type IS DISTINCT FROM 'MATERIAL' AND NEW.item_type = 'MATERIAL'
     AND auth.uid() IS NOT NULL
     AND COALESCE((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'), false) IS NOT TRUE THEN
    RAISE EXCEPTION 'Só Administrador ou Engenharia SST podem reclassificar um item como MATERIAL.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.guard_assignment_compliance() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.guard_item_type() FROM PUBLIC;
DO $grants2$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON FUNCTION private.guard_assignment_compliance() FROM anon;
    REVOKE ALL ON FUNCTION private.guard_item_type() FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON FUNCTION private.guard_assignment_compliance() FROM authenticated;
    REVOKE ALL ON FUNCTION private.guard_item_type() FROM authenticated;
  END IF;
END
$grants2$;

DROP TRIGGER IF EXISTS trg_assert_worker_compliance ON public.epi_assignments;
CREATE TRIGGER trg_assert_worker_compliance
  BEFORE INSERT ON public.epi_assignments
  FOR EACH ROW EXECUTE FUNCTION private.guard_assignment_compliance();

DROP TRIGGER IF EXISTS trg_guard_item_type ON public.epi_catalog;
CREATE TRIGGER trg_guard_item_type
  BEFORE UPDATE OF item_type ON public.epi_catalog
  FOR EACH ROW EXECUTE FUNCTION private.guard_item_type();

-- 2. RPCs de entrega (corpo de produção + linhas #3)

CREATE OR REPLACE FUNCTION public.assign_epi(p_worker_id uuid, p_catalog_id uuid, p_quantity integer DEFAULT 1, p_signature_url text DEFAULT NULL::text, p_selfie_url text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  PERFORM * FROM private.assert_operator_permission('operacoes', 'entregas');

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade deve ser maior que zero.';
  END IF;

  -- #3: EPI só sai para colaborador com ASO e NR em dia. MATERIAL não é bloqueado.
  IF COALESCE((SELECT item_type FROM public.epi_catalog WHERE id = p_catalog_id), 'EPI') <> 'MATERIAL' THEN
    PERFORM private.assert_worker_compliance(p_worker_id);
  END IF;

  FOR i IN 1..p_quantity LOOP
    INSERT INTO public.epi_assignments (
      catalog_id, worker_id, condition_on_delivery, digital_signature_url, audit_selfie_url
    )
    VALUES (
      p_catalog_id, p_worker_id, 'GOOD'::item_condition, p_signature_url, p_selfie_url
    );
  END LOOP;

  RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.complete_almoxarifado_order(p_order_id uuid, p_delivered_by text, p_signature_url text DEFAULT NULL::text, p_selfie_url text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor RECORD;
  v_order RECORD;
  v_item RECORD;
  v_site_id UUID;
  v_ca_number TEXT;
  v_lifespan INT;
  v_item_type TEXT;
  v_cat_status TEXT;
  v_cat_deleted TIMESTAMPTZ;
  v_res JSONB;
  v_compliance_checked BOOLEAN := false;
BEGIN
  SELECT * INTO v_actor FROM private.assert_operator_permission('operacoes', 'entregas');

  IF NULLIF(btrim(p_signature_url), '') IS NULL AND NULLIF(btrim(p_selfie_url), '') IS NULL THEN
    RAISE EXCEPTION 'Entrega sem comprovante: colete a assinatura ou a selfie do colaborador antes de confirmar.';
  END IF;

  SELECT * INTO v_order
  FROM public.almoxarifado_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.';
  END IF;

  IF v_order.deleted_at IS NOT NULL OR v_order.status NOT IN ('PREPARING', 'READY') THEN
    RAISE EXCEPTION 'Pedido #% não pode ser entregue (status: %).', v_order.order_number, v_order.status;
  END IF;

  IF jsonb_array_length(COALESCE(v_order.items, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'Pedido #% não tem itens.', v_order.order_number;
  END IF;

  v_site_id := COALESCE(v_order.site_id, (SELECT current_site_id FROM public.workers WHERE id = v_order.worker_id AND deleted_at IS NULL));
  IF v_site_id IS NULL THEN
    RAISE EXCEPTION 'Pedido #% sem obra definida: informe a obra do pedido ou do colaborador.', v_order.order_number;
  END IF;

  FOR v_item IN SELECT * FROM jsonb_to_recordset(v_order.items) AS x(catalog_id UUID, quantity INT, unit_price NUMERIC)
  LOOP
    SELECT ca_number, COALESCE(lifespan_days, 180), COALESCE(item_type, 'EPI'), status, deleted_at
    INTO v_ca_number, v_lifespan, v_item_type, v_cat_status, v_cat_deleted
    FROM public.epi_catalog
    WHERE id = v_item.catalog_id;

    IF v_cat_deleted IS NOT NULL THEN
      RAISE EXCEPTION 'Item excluído do catálogo não pode ser entregue.';
    END IF;
    IF v_cat_status IS DISTINCT FROM 'ACTIVE' THEN
      RAISE EXCEPTION 'Item inativo/descartado no catálogo não pode ser entregue.';
    END IF;

    -- #3: EPI só sai para colaborador com ASO e NR em dia. MATERIAL não é bloqueado.
    IF v_item_type <> 'MATERIAL' AND NOT v_compliance_checked THEN
      PERFORM private.assert_worker_compliance(v_order.worker_id);
      v_compliance_checked := true;
    END IF;

    INSERT INTO public.epi_assignments (
      catalog_id, worker_id, site_id, order_id, quantity, unit_price_at_delivery, expected_return_date,
      digital_signature_url, audit_selfie_url, ca_number, condition_on_delivery, assigned_at
    ) VALUES (
      v_item.catalog_id, v_order.worker_id, v_site_id, p_order_id, COALESCE(v_item.quantity, 1), COALESCE(v_item.unit_price, 0),
      CASE WHEN v_item_type = 'MATERIAL' THEN NULL ELSE (CURRENT_DATE + (v_lifespan || ' days')::INTERVAL)::date END,
      p_signature_url, p_selfie_url, v_ca_number, 'GOOD'::item_condition, NOW()
    );
  END LOOP;

  UPDATE public.almoxarifado_orders
  SET status = 'DELIVERED',
      delivered_at = NOW(),
      delivered_by = v_actor.actor_name,
      signature_url = p_signature_url,
      selfie_url = p_selfie_url,
      site_id = v_site_id,
      updated_at = NOW()
  WHERE id = p_order_id;

  SELECT to_jsonb(o) INTO v_res
  FROM public.almoxarifado_orders o
  WHERE o.id = p_order_id;

  RETURN v_res;
END;
$function$;

CREATE OR REPLACE FUNCTION public.replace_epi_atomic(p_worker_id uuid, p_old_assignment_id uuid, p_new_catalog_id uuid, p_signature_url text, p_selfie_url text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_old RECORD;
  v_cat RECORD;
  v_new_id uuid;
BEGIN
  PERFORM * FROM private.assert_operator_permission('operacoes', 'entregas');

  IF NULLIF(btrim(p_signature_url), '') IS NULL AND NULLIF(btrim(p_selfie_url), '') IS NULL THEN
    RAISE EXCEPTION 'Substituição exige assinatura digital ou selfie de evidência.';
  END IF;

  SELECT * INTO v_old
  FROM public.epi_assignments
  WHERE id = p_old_assignment_id
    AND worker_id = p_worker_id
    AND returned_at IS NULL
    AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cautela anterior não encontrada ou já encerrada.';
  END IF;

  SELECT id, unit_price, lifespan_days, ca_number, item_type, status, deleted_at
  INTO v_cat
  FROM public.epi_catalog
  WHERE id = p_new_catalog_id;

  IF NOT FOUND OR v_cat.deleted_at IS NOT NULL OR v_cat.status IS DISTINCT FROM 'ACTIVE' THEN
    RAISE EXCEPTION 'Novo item inativo ou não encontrado no catálogo.';
  END IF;

  -- #3: EPI só sai para colaborador com ASO e NR em dia. MATERIAL não é bloqueado.
  IF COALESCE(v_cat.item_type, 'EPI') <> 'MATERIAL' THEN
    PERFORM private.assert_worker_compliance(p_worker_id);
  END IF;

  INSERT INTO public.epi_assignments (
    worker_id, catalog_id, quantity, unit_price_at_delivery, ca_number,
    expected_return_date, condition_on_delivery, digital_signature_url, audit_selfie_url, assigned_at
  ) VALUES (
    p_worker_id, p_new_catalog_id, 1, COALESCE(v_cat.unit_price, 0), v_cat.ca_number,
    CASE WHEN COALESCE(v_cat.item_type, 'EPI') = 'MATERIAL' THEN NULL ELSE (CURRENT_DATE + (COALESCE(v_cat.lifespan_days, 180) || ' days')::INTERVAL)::date END,
    'GOOD'::item_condition, p_signature_url, p_selfie_url, NOW()
  )
  RETURNING id INTO v_new_id;

  UPDATE public.epi_assignments
  SET returned_at = NOW(),
      condition_on_return = 'DAMAGED',
      return_signature_url = COALESCE(NULLIF(btrim(p_signature_url), ''), return_signature_url),
      return_notes = 'Substituído por dano/desgaste'
  WHERE id = p_old_assignment_id;

  RETURN v_new_id;
END;
$function$;

-- ---------------------------------------------------------------------------
-- TESTE (rodar à parte, depois de aplicar; tudo é desfeito no final).
-- Cria colaborador, obra, 1 EPI e 1 MATERIAL de teste, entra como o ADMIN
-- (request.jwt.claims) e chama as RPCs de verdade.
-- Resultado esperado: termina com ERROR "ROLLBACK_TESTE: ok ..." e nada fica gravado.
-- ---------------------------------------------------------------------------
-- DO $teste$
-- DECLARE
--   v_admin uuid;
--   v_site uuid;
--   v_worker uuid;
--   v_epi uuid;
--   v_mat uuid;
--   v_nr uuid;
--   v_kardex_antes bigint;
--   v_msg text;
--   v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
-- BEGIN
--   SELECT id INTO v_admin FROM public.users WHERE role = 'ADMIN' AND deleted_at IS NULL LIMIT 1;
--   PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
--
--   INSERT INTO public.construction_sites (name) VALUES ('OBRA TESTE #3') RETURNING id INTO v_site;
--   INSERT INTO public.workers (full_name, cpf, registration_number, current_site_id, status)
--   VALUES ('TESTE #3', '52998224725', 'TESTE-3', v_site, 'ACTIVE') RETURNING id INTO v_worker;
--   INSERT INTO public.epi_catalog (name, category, item_type, status, lifespan_days)
--   VALUES ('EPI TESTE #3', 'TESTE', 'EPI', 'ACTIVE', 180) RETURNING id INTO v_epi;
--   INSERT INTO public.epi_catalog (name, category, item_type, status)
--   VALUES ('MATERIAL TESTE #3', 'TESTE', 'MATERIAL', 'ACTIVE') RETURNING id INTO v_mat;
--   PERFORM private.move_stock(v_site, v_epi, 5, 'AJUSTE', NULL, 'teste #3');
--   PERFORM private.move_stock(v_site, v_mat, 5, 'AJUSTE', NULL, 'teste #3');
--   SELECT id INTO v_nr FROM public.training_catalog WHERE nr_code = 'NR-35';
--
--   -- 0) sem ASO: EPI bloqueado, sem baixa nem Kardex
--   SELECT count(*) INTO v_kardex_antes FROM public.inventory_transactions WHERE site_id = v_site;
--   v_msg := NULL;
--   BEGIN PERFORM public.assign_epi(v_worker, v_epi, 1, 'teste/sig.png', NULL);
--   EXCEPTION WHEN check_violation THEN v_msg := SQLERRM; END;
--   IF COALESCE(v_msg, '') NOT LIKE 'Entrega bloqueada:%ASO%' THEN RAISE EXCEPTION 'FALHOU 0: sem ASO entregou (%)', v_msg; END IF;
--   IF (SELECT count(*) FROM public.inventory_transactions WHERE site_id = v_site) <> v_kardex_antes THEN
--     RAISE EXCEPTION 'FALHOU 0: gravou Kardex na entrega recusada'; END IF;
--
--   -- 0b) sem ASO, INSERT direto como as telas Scanner e Operações fazem: bloqueado
--   v_msg := NULL;
--   BEGIN INSERT INTO public.epi_assignments (catalog_id, worker_id, digital_signature_url, condition_on_delivery)
--     VALUES (v_epi, v_worker, 'teste/sig.png', 'GOOD');
--   EXCEPTION WHEN check_violation THEN v_msg := SQLERRM; END;
--   IF COALESCE(v_msg, '') NOT LIKE 'Entrega bloqueada:%ASO%' THEN RAISE EXCEPTION 'FALHOU 0b: insert direto entregou (%)', v_msg; END IF;
--
--   -- 0c) só ASO demissional: continua bloqueado
--   INSERT INTO public.worker_asos (worker_id, type, issued_at, validity_years, valid_until)
--   VALUES (v_worker, 'DEMISSIONAL', v_today, 1, v_today + 365);
--   v_msg := NULL;
--   BEGIN PERFORM public.assign_epi(v_worker, v_epi, 1, 'teste/sig.png', NULL);
--   EXCEPTION WHEN check_violation THEN v_msg := SQLERRM; END;
--   IF COALESCE(v_msg, '') NOT LIKE 'Entrega bloqueada:%ASO%' THEN RAISE EXCEPTION 'FALHOU 0c: ASO demissional liberou (%)', v_msg; END IF;
--
--   -- 1) ASO vencido: bloqueia com a data
--   INSERT INTO public.worker_asos (worker_id, type, issued_at, validity_years, valid_until)
--   VALUES (v_worker, 'PERIODICO', v_today - 400, 1, v_today - 1);
--   v_msg := NULL;
--   BEGIN PERFORM public.bulk_assign_epis(v_worker, jsonb_build_array(jsonb_build_object('catalog_id', v_epi, 'quantity', 1, 'signature_url', 'teste/sig.png')));
--   EXCEPTION WHEN check_violation THEN v_msg := SQLERRM; END;
--   IF v_msg IS DISTINCT FROM 'Entrega bloqueada: ASO vencido em ' || to_char(v_today - 1, 'DD/MM/YYYY') || '.' THEN
--     RAISE EXCEPTION 'FALHOU 1: ASO vencido (%)', v_msg; END IF;
--
--   -- 4) MATERIAL sai mesmo com ASO vencido
--   PERFORM public.assign_epi(v_worker, v_mat, 1, NULL, NULL);
--
--   -- 2) ASO em dia, mas NR-35 vencida: bloqueia
--   INSERT INTO public.worker_asos (worker_id, type, issued_at, validity_years, valid_until)
--   VALUES (v_worker, 'PERIODICO', v_today, 1, v_today + 365);
--   INSERT INTO public.worker_trainings (worker_id, training_id, instructor_name, completed_at, valid_until)
--   VALUES (v_worker, v_nr, 'TESTE', now() - interval '800 days', v_today - 10);
--   v_msg := NULL;
--   BEGIN PERFORM public.assign_epi(v_worker, v_epi, 1, 'teste/sig.png', NULL);
--   EXCEPTION WHEN check_violation THEN v_msg := SQLERRM; END;
--   IF COALESCE(v_msg, '') NOT LIKE 'Entrega bloqueada: treinamento NR-35 vencido em %' THEN
--     RAISE EXCEPTION 'FALHOU 2: NR vencida (%)', v_msg; END IF;
--
--   -- 3) NR-35 renovada: libera
--   INSERT INTO public.worker_trainings (worker_id, training_id, instructor_name, completed_at, valid_until)
--   VALUES (v_worker, v_nr, 'TESTE', now(), v_today + 700);
--   PERFORM public.assign_epi(v_worker, v_epi, 1, 'teste/sig.png', NULL);
--
--   -- 5) almoxarife não reclassifica EPI como MATERIAL; Administrador pode
--   v_msg := NULL;
--   PERFORM set_config('request.jwt.claims', json_build_object('sub', (SELECT id FROM public.users WHERE role = 'ALMOXARIFADO' AND deleted_at IS NULL LIMIT 1), 'role', 'authenticated')::text, true);
--   IF (SELECT public.current_user_role()) = 'ALMOXARIFADO' THEN
--     BEGIN UPDATE public.epi_catalog SET item_type = 'MATERIAL' WHERE id = v_epi;
--     EXCEPTION WHEN insufficient_privilege THEN v_msg := SQLERRM; END;
--     IF v_msg IS NULL THEN RAISE EXCEPTION 'FALHOU 5: almoxarife reclassificou como MATERIAL'; END IF;
--   END IF;
--   PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
--   UPDATE public.epi_catalog SET item_type = 'MATERIAL' WHERE id = v_epi;
--
--   RAISE EXCEPTION 'ROLLBACK_TESTE: ok (sem ASO, ASO demissional, ASO vencido, NR vencida e INSERT direto bloqueiam; MATERIAL e ASO/NR em dia liberam; só ADMIN/SST reclassificam)';
-- END
-- $teste$;

-- ---------------------------------------------------------------------------
-- ROLLBACK (se precisar desfazer). Nenhum dado é criado nem alterado por esta
-- migration; desfazer não perde nada. Ordem: recriar as 3 RPCs com o corpo de
-- produção de 03/12/2026 (abaixo) e depois remover a função nova.
-- ---------------------------------------------------------------------------
--
-- CREATE OR REPLACE FUNCTION public.assign_epi(p_worker_id uuid, p_catalog_id uuid, p_quantity integer DEFAULT 1, p_signature_url text DEFAULT NULL::text, p_selfie_url text DEFAULT NULL::text)
--  RETURNS boolean
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public', 'pg_temp'
-- AS $function$
-- BEGIN
--   PERFORM * FROM private.assert_operator_permission('operacoes', 'entregas');
--
--   IF p_quantity IS NULL OR p_quantity <= 0 THEN
--     RAISE EXCEPTION 'A quantidade deve ser maior que zero.';
--   END IF;
--
--   FOR i IN 1..p_quantity LOOP
--     INSERT INTO public.epi_assignments (
--       catalog_id, worker_id, condition_on_delivery, digital_signature_url, audit_selfie_url
--     )
--     VALUES (
--       p_catalog_id, p_worker_id, 'GOOD'::item_condition, p_signature_url, p_selfie_url
--     );
--   END LOOP;
--
--   RETURN TRUE;
-- END;
-- $function$;
--
-- CREATE OR REPLACE FUNCTION public.complete_almoxarifado_order(p_order_id uuid, p_delivered_by text, p_signature_url text DEFAULT NULL::text, p_selfie_url text DEFAULT NULL::text)
--  RETURNS jsonb
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public', 'pg_temp'
-- AS $function$
-- DECLARE
--   v_actor RECORD;
--   v_order RECORD;
--   v_item RECORD;
--   v_site_id UUID;
--   v_ca_number TEXT;
--   v_lifespan INT;
--   v_item_type TEXT;
--   v_cat_status TEXT;
--   v_cat_deleted TIMESTAMPTZ;
--   v_res JSONB;
-- BEGIN
--   SELECT * INTO v_actor FROM private.assert_operator_permission('operacoes', 'entregas');
--
--   IF NULLIF(btrim(p_signature_url), '') IS NULL AND NULLIF(btrim(p_selfie_url), '') IS NULL THEN
--     RAISE EXCEPTION 'Entrega sem comprovante: colete a assinatura ou a selfie do colaborador antes de confirmar.';
--   END IF;
--
--   SELECT * INTO v_order
--   FROM public.almoxarifado_orders
--   WHERE id = p_order_id
--   FOR UPDATE;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'Pedido não encontrado.';
--   END IF;
--
--   IF v_order.deleted_at IS NOT NULL OR v_order.status NOT IN ('PREPARING', 'READY') THEN
--     RAISE EXCEPTION 'Pedido #% não pode ser entregue (status: %).', v_order.order_number, v_order.status;
--   END IF;
--
--   IF jsonb_array_length(COALESCE(v_order.items, '[]'::jsonb)) = 0 THEN
--     RAISE EXCEPTION 'Pedido #% não tem itens.', v_order.order_number;
--   END IF;
--
--   v_site_id := COALESCE(v_order.site_id, (SELECT current_site_id FROM public.workers WHERE id = v_order.worker_id AND deleted_at IS NULL));
--   IF v_site_id IS NULL THEN
--     RAISE EXCEPTION 'Pedido #% sem obra definida: informe a obra do pedido ou do colaborador.', v_order.order_number;
--   END IF;
--
--   FOR v_item IN SELECT * FROM jsonb_to_recordset(v_order.items) AS x(catalog_id UUID, quantity INT, unit_price NUMERIC)
--   LOOP
--     SELECT ca_number, COALESCE(lifespan_days, 180), COALESCE(item_type, 'EPI'), status, deleted_at
--     INTO v_ca_number, v_lifespan, v_item_type, v_cat_status, v_cat_deleted
--     FROM public.epi_catalog
--     WHERE id = v_item.catalog_id;
--
--     IF v_cat_deleted IS NOT NULL THEN
--       RAISE EXCEPTION 'Item excluído do catálogo não pode ser entregue.';
--     END IF;
--     IF v_cat_status IS DISTINCT FROM 'ACTIVE' THEN
--       RAISE EXCEPTION 'Item inativo/descartado no catálogo não pode ser entregue.';
--     END IF;
--
--     INSERT INTO public.epi_assignments (
--       catalog_id, worker_id, site_id, order_id, quantity, unit_price_at_delivery, expected_return_date,
--       digital_signature_url, audit_selfie_url, ca_number, condition_on_delivery, assigned_at
--     ) VALUES (
--       v_item.catalog_id, v_order.worker_id, v_site_id, p_order_id, COALESCE(v_item.quantity, 1), COALESCE(v_item.unit_price, 0),
--       CASE WHEN v_item_type = 'MATERIAL' THEN NULL ELSE (CURRENT_DATE + (v_lifespan || ' days')::INTERVAL)::date END,
--       p_signature_url, p_selfie_url, v_ca_number, 'GOOD'::item_condition, NOW()
--     );
--   END LOOP;
--
--   UPDATE public.almoxarifado_orders
--   SET status = 'DELIVERED',
--       delivered_at = NOW(),
--       delivered_by = v_actor.actor_name,
--       signature_url = p_signature_url,
--       selfie_url = p_selfie_url,
--       site_id = v_site_id,
--       updated_at = NOW()
--   WHERE id = p_order_id;
--
--   SELECT to_jsonb(o) INTO v_res
--   FROM public.almoxarifado_orders o
--   WHERE o.id = p_order_id;
--
--   RETURN v_res;
-- END;
-- $function$;
--
-- CREATE OR REPLACE FUNCTION public.replace_epi_atomic(p_worker_id uuid, p_old_assignment_id uuid, p_new_catalog_id uuid, p_signature_url text, p_selfie_url text DEFAULT NULL::text)
--  RETURNS uuid
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public', 'pg_temp'
-- AS $function$
-- DECLARE
--   v_old RECORD;
--   v_cat RECORD;
--   v_new_id uuid;
-- BEGIN
--   PERFORM * FROM private.assert_operator_permission('operacoes', 'entregas');
--
--   IF NULLIF(btrim(p_signature_url), '') IS NULL AND NULLIF(btrim(p_selfie_url), '') IS NULL THEN
--     RAISE EXCEPTION 'Substituição exige assinatura digital ou selfie de evidência.';
--   END IF;
--
--   SELECT * INTO v_old
--   FROM public.epi_assignments
--   WHERE id = p_old_assignment_id
--     AND worker_id = p_worker_id
--     AND returned_at IS NULL
--     AND deleted_at IS NULL
--   FOR UPDATE;
--
--   IF NOT FOUND THEN
--     RAISE EXCEPTION 'Cautela anterior não encontrada ou já encerrada.';
--   END IF;
--
--   SELECT id, unit_price, lifespan_days, ca_number, item_type, status, deleted_at
--   INTO v_cat
--   FROM public.epi_catalog
--   WHERE id = p_new_catalog_id;
--
--   IF NOT FOUND OR v_cat.deleted_at IS NOT NULL OR v_cat.status IS DISTINCT FROM 'ACTIVE' THEN
--     RAISE EXCEPTION 'Novo item inativo ou não encontrado no catálogo.';
--   END IF;
--
--   INSERT INTO public.epi_assignments (
--     worker_id, catalog_id, quantity, unit_price_at_delivery, ca_number,
--     expected_return_date, condition_on_delivery, digital_signature_url, audit_selfie_url, assigned_at
--   ) VALUES (
--     p_worker_id, p_new_catalog_id, 1, COALESCE(v_cat.unit_price, 0), v_cat.ca_number,
--     CASE WHEN COALESCE(v_cat.item_type, 'EPI') = 'MATERIAL' THEN NULL ELSE (CURRENT_DATE + (COALESCE(v_cat.lifespan_days, 180) || ' days')::INTERVAL)::date END,
--     'GOOD'::item_condition, p_signature_url, p_selfie_url, NOW()
--   )
--   RETURNING id INTO v_new_id;
--
--   UPDATE public.epi_assignments
--   SET returned_at = NOW(),
--       condition_on_return = 'DAMAGED',
--       return_signature_url = COALESCE(NULLIF(btrim(p_signature_url), ''), return_signature_url),
--       return_notes = 'Substituído por dano/desgaste'
--   WHERE id = p_old_assignment_id;
--
--   RETURN v_new_id;
-- END;
-- $function$;
--
-- DROP TRIGGER IF EXISTS trg_guard_item_type ON public.epi_catalog;
-- DROP TRIGGER IF EXISTS trg_assert_worker_compliance ON public.epi_assignments;
-- DROP FUNCTION IF EXISTS private.guard_item_type();
-- DROP FUNCTION IF EXISTS private.guard_assignment_compliance();
-- DROP FUNCTION IF EXISTS private.assert_worker_compliance(uuid);
