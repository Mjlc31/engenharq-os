-- #5 Estoque: trava no ajuste de saldo e ordem fixa nos itens do pedido do KDS.
--
-- O que muda:
-- 1. set_site_stock trava a linha do saldo (FOR UPDATE) antes de ler. Antes, dois ajustes
--    simultâneos liam o mesmo saldo e o segundo gravava uma diferença errada no Kardex.
-- 2. complete_almoxarifado_order processa os itens ordenados por catalog_id, para que
--    dois pedidos com os mesmos itens não travem um ao outro (deadlock).
-- (discard_epi com p_site_id obrigatório e a tela de descarte já estão na main, 20261201120100.)
--
-- ORDEM DE APLICAÇÃO: esta migration parte do complete_almoxarifado_order do PR #26
-- (20261203120000_bloqueio_entrega_aso_nr.sql, bloqueio por ASO/NR). Aplique o #26 antes.
-- O bloco abaixo recusa a aplicação se o #26 ainda não estiver no banco, para não
-- apagar o bloqueio de ASO/NR.
-- set_site_stock parte do corpo em produção (lido em 04/12/2026).

DO $guard$
BEGIN
  IF to_regprocedure('private.assert_worker_compliance(uuid)') IS NULL THEN
    RAISE EXCEPTION 'Aplique antes a migration 20261203120000_bloqueio_entrega_aso_nr.sql (PR #26).';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.set_site_stock(p_catalog_id uuid, p_site_id uuid, p_quantity integer, p_notes text DEFAULT NULL::text)
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_current integer;
BEGIN
  PERFORM * FROM private.assert_operator_permission('estoque', 'edit');

  IF p_quantity IS NULL OR p_quantity < 0 THEN
    RAISE EXCEPTION 'O saldo não pode ser negativo.';
  END IF;
  IF p_site_id IS NULL THEN
    RAISE EXCEPTION 'Selecione a obra para ajustar o saldo.';
  END IF;

  -- #5: garante a linha e trava antes de ler o saldo. Dois ajustes ao mesmo tempo
  -- esperam um pelo outro e a diferença é calculada sobre o saldo já atualizado.
  INSERT INTO public.site_inventory (site_id, catalog_id, quantity)
  VALUES (p_site_id, p_catalog_id, 0)
  ON CONFLICT (site_id, catalog_id) DO NOTHING;

  SELECT quantity INTO v_current
  FROM public.site_inventory
  WHERE site_id = p_site_id AND catalog_id = p_catalog_id
  FOR UPDATE;

  PERFORM private.move_stock(p_site_id, p_catalog_id, p_quantity - COALESCE(v_current, 0), 'AJUSTE', NULL,
    COALESCE(p_notes, 'Ajuste manual de saldo'));

  RETURN p_quantity;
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

  -- #5: itens em ordem fixa de catalog_id. Dois pedidos com os mesmos itens travam o
  -- saldo (site_inventory FOR UPDATE, via gatilho de estoque) sempre na mesma ordem e não
  -- entram em deadlock. Desempate pela posição no JSON para manter o pedido estável.
  FOR v_item IN
    SELECT x.catalog_id, x.quantity, x.unit_price
    FROM ROWS FROM (jsonb_to_recordset(v_order.items) AS (catalog_id UUID, quantity INT, unit_price NUMERIC))
      WITH ORDINALITY AS x(catalog_id, quantity, unit_price, ord)
    ORDER BY x.catalog_id, x.ord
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

-- Teste (rode à parte, num banco de teste, com a migration aplicada; termina em ROLLBACK_TESTE):
-- DO $teste$
-- DECLARE
--   v_def text;
-- BEGIN
--   v_def := pg_get_functiondef('public.set_site_stock(uuid,uuid,integer,text)'::regprocedure);
--   IF position('FOR UPDATE' IN v_def) = 0 THEN
--     RAISE EXCEPTION 'set_site_stock sem FOR UPDATE';
--   END IF;
--   v_def := pg_get_functiondef('public.complete_almoxarifado_order(uuid,text,text,text)'::regprocedure);
--   IF position('ORDER BY x.catalog_id' IN v_def) = 0 THEN
--     RAISE EXCEPTION 'complete_almoxarifado_order sem ORDER BY catalog_id';
--   END IF;
--   IF position('assert_worker_compliance' IN v_def) = 0 THEN
--     RAISE EXCEPTION 'complete_almoxarifado_order perdeu o bloqueio de ASO/NR do #26';
--   END IF;
--   RAISE EXCEPTION 'ROLLBACK_TESTE';
-- END
-- $teste$;

-- ROLLBACK (volta ao estado anterior: set_site_stock de produção e complete_almoxarifado_order do #26)
-- CREATE OR REPLACE FUNCTION public.set_site_stock(p_catalog_id uuid, p_site_id uuid, p_quantity integer, p_notes text DEFAULT NULL::text)
--  RETURNS integer
--  LANGUAGE plpgsql
--  SECURITY DEFINER
--  SET search_path TO 'public', 'pg_temp'
-- AS $function$
-- DECLARE
--   v_current integer;
-- BEGIN
--   PERFORM * FROM private.assert_operator_permission('estoque', 'edit');
--
--   IF p_quantity IS NULL OR p_quantity < 0 THEN
--     RAISE EXCEPTION 'O saldo não pode ser negativo.';
--   END IF;
--   IF p_site_id IS NULL THEN
--     RAISE EXCEPTION 'Selecione a obra para ajustar o saldo.';
--   END IF;
--
--   SELECT quantity INTO v_current
--   FROM public.site_inventory
--   WHERE site_id = p_site_id AND catalog_id = p_catalog_id;
--
--   PERFORM private.move_stock(p_site_id, p_catalog_id, p_quantity - COALESCE(v_current, 0), 'AJUSTE', NULL,
--     COALESCE(p_notes, 'Ajuste manual de saldo'));
--
--   RETURN p_quantity;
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
--   v_compliance_checked BOOLEAN := false;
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
--     -- #3: EPI só sai para colaborador com ASO e NR em dia. MATERIAL não é bloqueado.
--     IF v_item_type <> 'MATERIAL' AND NOT v_compliance_checked THEN
--       PERFORM private.assert_worker_compliance(v_order.worker_id);
--       v_compliance_checked := true;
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
