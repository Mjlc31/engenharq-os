-- =====================================================================================
-- Onda 1.2: Separação MATERIAL vs EPI (NR-6), Guardas nas 10 RPCs, Operações Atômicas,
--           Descarte por Obra (p_site_id) e Agregação Dashboard (get_dashboard_summary)
-- Resolve: P0-4, P1-2, P1-3, P1-6 e P1-7
-- =====================================================================================

-- 1. Coluna return_notes em epi_assignments para persistir justificativas de devolução/extravio
ALTER TABLE public.epi_assignments
  ADD COLUMN IF NOT EXISTS return_notes text;

-- -------------------------------------------------------------------------------------
-- 2. P1-2: Materiais civis (MATERIAL) não travam exclusão de catálogo por cautela nem
--          demissão/exclusão de colaborador (são itens de consumo imediato).
-- -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.guard_catalog_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_saldo integer;
  v_ativas integer;
BEGIN
  IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
    SELECT COALESCE(SUM(quantity), 0) INTO v_saldo
    FROM public.site_inventory
    WHERE catalog_id = OLD.id;

    IF v_saldo > 0 THEN
      RAISE EXCEPTION 'O item "%" ainda tem % em estoque. Registre o descarte ou zere o saldo das obras antes de excluir.', OLD.name, v_saldo;
    END IF;

    IF COALESCE(OLD.item_type, 'EPI') <> 'MATERIAL' THEN
      SELECT count(*) INTO v_ativas
      FROM public.epi_assignments
      WHERE catalog_id = OLD.id
        AND deleted_at IS NULL
        AND returned_at IS NULL;

      IF v_ativas > 0 THEN
        RAISE EXCEPTION 'O EPI "%" está em % cautela(s) ativa(s). Registre a devolução ou o extravio antes de excluir.', OLD.name, v_ativas;
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.guard_worker_exit()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_ativas integer;
BEGIN
  IF (OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL)
     OR (NEW.status = 'DISMISSED' AND OLD.status IS DISTINCT FROM 'DISMISSED') THEN
    SELECT count(*) INTO v_ativas
    FROM public.epi_assignments ea
    JOIN public.epi_catalog ec ON ec.id = ea.catalog_id
    WHERE ea.worker_id = OLD.id
      AND ea.deleted_at IS NULL
      AND ea.returned_at IS NULL
      AND COALESCE(ec.item_type, 'EPI') <> 'MATERIAL';

    IF v_ativas > 0 THEN
      RAISE EXCEPTION 'O colaborador "%" ainda está com % EPI(s) em posse. Registre a devolução ou o extravio em Operações antes de desligar ou excluir.', OLD.full_name, v_ativas;
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- -------------------------------------------------------------------------------------
-- 3. P0-4 + P1-2 + P1-3 + P1-6: Guardas de permissão e atomicidade nas RPCs
-- -------------------------------------------------------------------------------------

-- 3.1 set_site_stock
CREATE OR REPLACE FUNCTION public.set_site_stock(
  p_catalog_id uuid,
  p_site_id uuid,
  p_quantity integer,
  p_notes text DEFAULT NULL::text
)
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

  SELECT quantity INTO v_current
  FROM public.site_inventory
  WHERE site_id = p_site_id AND catalog_id = p_catalog_id;

  PERFORM private.move_stock(p_site_id, p_catalog_id, p_quantity - COALESCE(v_current, 0), 'AJUSTE', NULL,
    COALESCE(p_notes, 'Ajuste manual de saldo'));

  RETURN p_quantity;
END;
$function$;

-- 3.2 register_stock_entry
CREATE OR REPLACE FUNCTION public.register_stock_entry(
  p_catalog_id uuid,
  p_site_id uuid,
  p_quantity integer,
  p_unit_price numeric DEFAULT 0,
  p_invoice_number text DEFAULT NULL::text,
  p_supplier text DEFAULT NULL::text,
  p_notes text DEFAULT NULL::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_purchase public.epi_purchases;
BEGIN
  PERFORM * FROM private.assert_operator_permission('estoque', 'create');

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade deve ser maior que zero.';
  END IF;
  IF p_site_id IS NULL THEN
    RAISE EXCEPTION 'Selecione a obra que recebe o estoque.';
  END IF;

  INSERT INTO public.epi_purchases (catalog_id, site_id, quantity, unit_price, invoice_number, supplier, notes, registered_by)
  VALUES (p_catalog_id, p_site_id, p_quantity, COALESCE(p_unit_price, 0), p_invoice_number, p_supplier, p_notes, auth.uid())
  RETURNING * INTO v_purchase;

  PERFORM private.move_stock(p_site_id, p_catalog_id, p_quantity, 'ENTRADA_COMPRA', NULL,
    'Entrada NF ' || COALESCE(p_invoice_number, 'S/N') || ' - Fornecedor: ' || COALESCE(p_supplier, 'N/A') || COALESCE(' - ' || p_notes, ''));

  IF COALESCE(p_unit_price, 0) > 0 THEN
    UPDATE public.epi_catalog SET unit_price = p_unit_price WHERE id = p_catalog_id;
  END IF;

  RETURN to_jsonb(v_purchase);
END;
$function$;

-- 3.3 discard_epi (P0-4 + P1-3: requer permissão descarte e p_site_id explícito)
DROP FUNCTION IF EXISTS public.discard_epi(uuid, integer, text, text);

CREATE OR REPLACE FUNCTION public.discard_epi(
  p_catalog_id uuid,
  p_quantity integer,
  p_reason text,
  p_notes text DEFAULT NULL::text,
  p_site_id uuid DEFAULT NULL::uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  -- Apenas ADMIN, SAFETY_ENGINEER, SITE_MANAGER (ou ALMOXARIFADO se explicitamente habilitado em permissions)
  PERFORM * FROM private.assert_operator_permission(
    'estoque',
    'descarte',
    ARRAY['ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO']::public.user_role[],
    ARRAY['ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER']::public.user_role[]
  );

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'Quantidade de descarte deve ser maior que zero.';
  END IF;
  IF p_site_id IS NULL THEN
    RAISE EXCEPTION 'Selecione a obra de onde os itens serão descartados.';
  END IF;

  PERFORM private.move_stock(p_site_id, p_catalog_id, -p_quantity, 'DESCARTE', NULL,
    'Descarte de item: ' || p_reason || COALESCE(' - ' || p_notes, ''));

  UPDATE public.epi_catalog
  SET discard_reason = p_reason, discard_notes = p_notes, discarded_at = NOW()
  WHERE id = p_catalog_id;

  RETURN TRUE;
END;
$function$;

-- 3.4 transfer_epi_send
CREATE OR REPLACE FUNCTION public.transfer_epi_send(
  p_catalog_id uuid,
  p_origin_site_id uuid,
  p_destination_site_id uuid,
  p_quantity integer,
  p_sender_id uuid,
  p_sender_name text,
  p_notes text DEFAULT NULL::text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_transfer_id UUID;
  v_actor RECORD;
  v_dest TEXT;
BEGIN
  SELECT * INTO v_actor FROM private.assert_operator_permission('operacoes', 'transferencias_enviar');

  IF p_quantity IS NULL OR p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade deve ser maior que zero.';
  END IF;
  IF p_origin_site_id IS NULL OR p_destination_site_id IS NULL THEN
    RAISE EXCEPTION 'Informe a obra de origem e de destino.';
  END IF;
  IF p_origin_site_id = p_destination_site_id THEN
    RAISE EXCEPTION 'A obra de origem e destino devem ser diferentes.';
  END IF;

  SELECT name INTO v_dest FROM public.construction_sites WHERE id = p_destination_site_id AND deleted_at IS NULL;
  IF v_dest IS NULL THEN
    RAISE EXCEPTION 'Obra de destino não encontrada ou excluída.';
  END IF;

  PERFORM private.move_stock(p_origin_site_id, p_catalog_id, -p_quantity, 'TRANSFERENCIA_SAIDA', NULL,
    'Transferência para ' || v_dest || COALESCE(' - ' || p_notes, ''));

  INSERT INTO public.site_transfers (
    catalog_id, origin_site_id, destination_site_id, quantity, status, sender_user_id, sender_name, sent_at, notes
  ) VALUES (
    p_catalog_id, p_origin_site_id, p_destination_site_id, p_quantity, 'EM_TRANSITO', auth.uid(), v_actor.actor_name, NOW(), p_notes
  ) RETURNING id INTO v_transfer_id;

  RETURN v_transfer_id;
END;
$function$;

-- 3.5 transfer_epi_receive
CREATE OR REPLACE FUNCTION public.transfer_epi_receive(
  p_transfer_id uuid,
  p_receiver_id uuid,
  p_receiver_name text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_transfer RECORD;
  v_actor RECORD;
  v_origin TEXT;
BEGIN
  SELECT * INTO v_actor FROM private.assert_operator_permission('operacoes', 'transferencias_receber');

  SELECT * INTO v_transfer
  FROM public.site_transfers
  WHERE id = p_transfer_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transferência não encontrada.';
  END IF;
  IF v_transfer.status <> 'EM_TRANSITO' THEN
    RAISE EXCEPTION 'Esta transferência já foi finalizada ou cancelada (status atual: %).', v_transfer.status;
  END IF;

  SELECT name INTO v_origin FROM public.construction_sites WHERE id = v_transfer.origin_site_id;

  PERFORM private.move_stock(v_transfer.destination_site_id, v_transfer.catalog_id, v_transfer.quantity, 'TRANSFERENCIA_ENTRADA', NULL,
    'Recebido de ' || COALESCE(v_origin, 'outra obra'));

  UPDATE public.site_transfers
  SET status = 'RECEBIDO', receiver_user_id = auth.uid(), receiver_name = v_actor.actor_name, received_at = NOW()
  WHERE id = p_transfer_id;

  RETURN TRUE;
END;
$function$;

-- 3.6 complete_almoxarifado_order (P0-4 + P1-2 + P1-7)
CREATE OR REPLACE FUNCTION public.complete_almoxarifado_order(
  p_order_id uuid,
  p_delivered_by text,
  p_signature_url text DEFAULT NULL::text,
  p_selfie_url text DEFAULT NULL::text
)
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

    -- MATERIAL tem expected_return_date NULL (consumo civil sem previsão de devolução NR-6)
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

-- 3.7 cancel_or_delete_almoxarifado_order
CREATE OR REPLACE FUNCTION public.cancel_or_delete_almoxarifado_order(
  p_order_id uuid,
  p_cancelled_by text,
  p_reason text DEFAULT 'Cancelamento/Exclusão solicitada pelo Administrador'::text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_actor RECORD;
  v_order RECORD;
  v_count INT;
  v_res JSONB;
BEGIN
  SELECT * INTO v_actor FROM private.assert_operator_permission('operacoes', 'entregas');

  SELECT * INTO v_order
  FROM public.almoxarifado_orders
  WHERE id = p_order_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pedido não encontrado.';
  END IF;

  IF v_order.deleted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Este pedido já foi excluído previamente.';
  END IF;

  UPDATE public.almoxarifado_orders
  SET status = 'CANCELLED',
      deleted_at = NOW(),
      cancellation_reason = p_reason,
      cancelled_by = v_actor.actor_name,
      updated_at = NOW()
  WHERE id = p_order_id;

  IF v_order.status = 'DELIVERED' THEN
    UPDATE public.epi_assignments
    SET deleted_at = NOW(),
        condition_on_return = COALESCE(condition_on_return, 'ESTORNO_BALCAO')
    WHERE order_id = p_order_id AND deleted_at IS NULL;

    GET DIAGNOSTICS v_count = ROW_COUNT;
    IF v_count = 0 THEN
      RAISE EXCEPTION 'Pedido #% não tem cautelas vinculadas (entregue antes de 06/11/2026). Estorne pelas cautelas do colaborador.', v_order.order_number;
    END IF;
  END IF;

  SELECT to_jsonb(o) INTO v_res
  FROM public.almoxarifado_orders o
  WHERE o.id = p_order_id;

  RETURN v_res;
END;
$function$;

-- 3.8 assign_epi e bulk_assign_epis (exigindo permissão + evidência via trigger/parâmetros)
DROP FUNCTION IF EXISTS public.assign_epi(uuid, uuid, integer);

CREATE OR REPLACE FUNCTION public.assign_epi(
  p_worker_id uuid,
  p_catalog_id uuid,
  p_quantity integer DEFAULT 1,
  p_signature_url text DEFAULT NULL::text,
  p_selfie_url text DEFAULT NULL::text
)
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

CREATE OR REPLACE FUNCTION public.bulk_assign_epis(p_worker_id uuid, p_assignments jsonb)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_assignment JSONB;
  v_catalog_id UUID;
  v_qty INTEGER;
  v_sig TEXT;
  v_selfie TEXT;
BEGIN
  PERFORM * FROM private.assert_operator_permission('operacoes', 'entregas');

  FOR v_assignment IN SELECT * FROM jsonb_array_elements(p_assignments)
  LOOP
    v_catalog_id := COALESCE((v_assignment->>'catalog_id')::UUID, (v_assignment->>'epi_id')::UUID);
    v_qty := COALESCE((v_assignment->>'quantity')::INTEGER, 1);
    v_sig := NULLIF(btrim(v_assignment->>'signature_url'), '');
    v_selfie := NULLIF(btrim(v_assignment->>'selfie_url'), '');

    PERFORM public.assign_epi(p_worker_id, v_catalog_id, v_qty, v_sig, v_selfie);
  END LOOP;

  RETURN TRUE;
END;
$function$;

-- 3.9 return_epi (P0-4 + P0-6: aceita GOOD, DAMAGED, DISCARDED, LOST + assinatura + observações)
DROP FUNCTION IF EXISTS public.return_epi(uuid, item_condition);

CREATE OR REPLACE FUNCTION public.return_epi(
  p_assignment_id uuid,
  p_condition text DEFAULT 'GOOD',
  p_return_signature_url text DEFAULT NULL::text,
  p_return_notes text DEFAULT NULL::text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_cond text := upper(coalesce(btrim(p_condition), 'GOOD'));
BEGIN
  PERFORM * FROM private.assert_operator_permission('operacoes', 'entregas');

  IF v_cond NOT IN ('GOOD', 'DAMAGED', 'DISCARDED', 'LOST') THEN
    RAISE EXCEPTION 'Condição de devolução inválida: %.', v_cond;
  END IF;

  IF NULLIF(btrim(p_return_signature_url), '') IS NULL THEN
    RAISE EXCEPTION 'Colete a assinatura digital do colaborador para confirmar a devolução.';
  END IF;

  UPDATE public.epi_assignments
  SET returned_at = now(),
      condition_on_return = v_cond,
      return_signature_url = p_return_signature_url,
      return_notes = NULLIF(btrim(p_return_notes), '')
  WHERE id = p_assignment_id
    AND returned_at IS NULL
    AND deleted_at IS NULL;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cautela não encontrada, já devolvida ou estornada.';
  END IF;

  RETURN TRUE;
END;
$function$;

-- -------------------------------------------------------------------------------------
-- 4. P1-6: RPCs atômicas para Substituição e Extravio de EPI
-- -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.replace_epi_atomic(
  p_worker_id uuid,
  p_old_assignment_id uuid,
  p_new_catalog_id uuid,
  p_signature_url text,
  p_selfie_url text DEFAULT NULL::text
)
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

CREATE OR REPLACE FUNCTION public.register_epi_loss_atomic(
  p_assignment_id uuid,
  p_reason text,
  p_observations text DEFAULT NULL::text,
  p_signature_url text DEFAULT NULL::text,
  p_selfie_url text DEFAULT NULL::text
)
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
      audit_selfie_url = COALESCE(NULLIF(btrim(p_selfie_url), ''), audit_selfie_url),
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

-- -------------------------------------------------------------------------------------
-- 5. P1-7: Agregação exata server-side para o Dashboard (sem truncamento de limit)
-- -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_dashboard_summary(p_site_id uuid DEFAULT NULL::uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_role public.user_role;
  v_today date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_month_start timestamptz := date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  v_year_start timestamptz := date_trunc('year', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  v_today_start timestamptz := date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo';
  v_alert_days integer := 30;
  v_stats jsonb;
  v_almox jsonb;
  v_compliance jsonb;
  v_monthly jsonb;
  v_recent jsonb;
BEGIN
  v_role := public.current_user_role();
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Acesso negado: usuário não autenticado ou desativado.';
  END IF;

  SELECT COALESCE(default_expiration_alert_days, 30) INTO v_alert_days
  FROM public.system_settings
  ORDER BY created_at
  LIMIT 1;
  v_alert_days := LEAST(GREATEST(COALESCE(v_alert_days, 30), 1), 180);

  -- Estatísticas de colaboradores e cautelas NR-6 (excluindo MATERIAL)
  SELECT jsonb_build_object(
    'activeWorkers', (
      SELECT count(*) FROM public.workers w
      WHERE w.deleted_at IS NULL
        AND upper(coalesce(w.status, 'ACTIVE')) IN ('ACTIVE', 'ATIVO')
        AND (p_site_id IS NULL OR w.current_site_id = p_site_id)
    ),
    'inactiveWorkers', (
      SELECT count(*) FROM public.workers w
      WHERE w.deleted_at IS NULL
        AND upper(coalesce(w.status, '')) IN ('INACTIVE', 'INATIVO', 'DISMISSED', 'DESLIGADO', 'VACATION', 'FÉRIAS', 'FERIAS')
        AND (p_site_id IS NULL OR w.current_site_id = p_site_id)
    ),
    'totalWorkers', (
      SELECT count(*) FROM public.workers w
      WHERE w.deleted_at IS NULL
        AND (p_site_id IS NULL OR w.current_site_id = p_site_id)
    ),
    'inUse', (
      SELECT COALESCE(sum(COALESCE(ea.quantity, 1)), 0)
      FROM public.epi_assignments ea
      JOIN public.workers w ON w.id = ea.worker_id AND w.deleted_at IS NULL
      JOIN public.epi_catalog ec ON ec.id = ea.catalog_id AND ec.deleted_at IS NULL
      WHERE ea.deleted_at IS NULL
        AND ea.returned_at IS NULL
        AND COALESCE(ec.item_type, 'EPI') <> 'MATERIAL'
        AND (p_site_id IS NULL OR COALESCE(ea.site_id, w.current_site_id) = p_site_id)
    ),
    'totalStock', (
      SELECT CASE
        WHEN p_site_id IS NULL THEN COALESCE(sum(COALESCE(ec.current_stock, 0)), 0)
        ELSE (
          SELECT COALESCE(sum(si.quantity), 0)
          FROM public.site_inventory si
          JOIN public.epi_catalog ec2 ON ec2.id = si.catalog_id AND ec2.deleted_at IS NULL
          WHERE si.site_id = p_site_id
        )
      END
      FROM public.epi_catalog ec
      WHERE ec.deleted_at IS NULL
    ),
    'returnedMonth', (
      SELECT count(*)
      FROM public.epi_assignments ea
      JOIN public.workers w ON w.id = ea.worker_id AND w.deleted_at IS NULL
      JOIN public.epi_catalog ec ON ec.id = ea.catalog_id AND ec.deleted_at IS NULL
      WHERE ea.deleted_at IS NULL
        AND ea.returned_at >= v_month_start
        AND COALESCE(ec.item_type, 'EPI') <> 'MATERIAL'
        AND (p_site_id IS NULL OR COALESCE(ea.site_id, w.current_site_id) = p_site_id)
    ),
    'lostCount', (
      SELECT count(*)
      FROM public.epi_assignments ea
      JOIN public.workers w ON w.id = ea.worker_id AND w.deleted_at IS NULL
      JOIN public.epi_catalog ec ON ec.id = ea.catalog_id AND ec.deleted_at IS NULL
      WHERE ea.deleted_at IS NULL
        AND COALESCE(ea.returned_at, ea.assigned_at) >= v_year_start
        AND upper(coalesce(ea.condition_on_return, '')) IN ('LOST', 'EXTRAVIADO', 'PERDA')
        AND COALESCE(ec.item_type, 'EPI') <> 'MATERIAL'
        AND (p_site_id IS NULL OR COALESCE(ea.site_id, w.current_site_id) = p_site_id)
    ),
    'avgRetentionDays', (
      SELECT COALESCE(ROUND(AVG(GREATEST(0, EXTRACT(EPOCH FROM (now() - ea.assigned_at)) / 86400))), 0)::int
      FROM public.epi_assignments ea
      JOIN public.workers w ON w.id = ea.worker_id AND w.deleted_at IS NULL
      JOIN public.epi_catalog ec ON ec.id = ea.catalog_id AND ec.deleted_at IS NULL
      WHERE ea.deleted_at IS NULL
        AND ea.returned_at IS NULL
        AND COALESCE(ec.item_type, 'EPI') <> 'MATERIAL'
        AND (p_site_id IS NULL OR COALESCE(ea.site_id, w.current_site_id) = p_site_id)
    )
  ) INTO v_stats;

  -- Estatísticas do Balcão KDS (fila inclui PREPARING e READY, sem truncamento de 200 linhas)
  WITH base_orders AS (
    SELECT o.*
    FROM public.almoxarifado_orders o
    WHERE o.deleted_at IS NULL
      AND (p_site_id IS NULL OR o.site_id = p_site_id)
  ),
  delivered AS (
    SELECT * FROM base_orders WHERE status = 'DELIVERED'
  ),
  delivered_today AS (
    SELECT * FROM delivered WHERE delivered_at >= v_today_start
  ),
  sla_base AS (
    SELECT requested_at, delivered_at FROM delivered_today
    UNION ALL
    SELECT requested_at, delivered_at FROM (
      SELECT requested_at, delivered_at FROM delivered ORDER BY delivered_at DESC LIMIT 20
    ) fallback
    WHERE NOT EXISTS (SELECT 1 FROM delivered_today)
  ),
  item_totals AS (
    SELECT COALESCE(NULLIF(btrim(it->>'name'), ''), 'Item') AS name,
           SUM(COALESCE((it->>'quantity')::int, 1))::int AS cnt
    FROM delivered o,
         jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) it
    GROUP BY 1
    ORDER BY cnt DESC
  ),
  item_sum AS (
    SELECT COALESCE(SUM(cnt), 0) AS total_cnt FROM item_totals
  )
  SELECT jsonb_build_object(
    'pendingInQueue', (SELECT count(*) FROM base_orders WHERE status IN ('PREPARING', 'READY')),
    'ordersToday', (SELECT count(*) FROM delivered_today),
    'itemsExpeditedToday', (
      SELECT COALESCE(sum(COALESCE((it->>'quantity')::int, 1)), 0)
      FROM delivered_today o,
           jsonb_array_elements(CASE WHEN jsonb_typeof(o.items) = 'array' THEN o.items ELSE '[]'::jsonb END) it
    ),
    'avgSlaSeconds', (
      SELECT COALESCE(ROUND(AVG(GREATEST(0, EXTRACT(EPOCH FROM (delivered_at - requested_at))))), 0)::int
      FROM sla_base
      WHERE requested_at IS NOT NULL AND delivered_at IS NOT NULL
    ),
    'signatureComplianceRate', (
      SELECT CASE WHEN count(*) = 0 THEN 100
        ELSE ROUND((count(*) FILTER (WHERE NULLIF(btrim(signature_url), '') IS NOT NULL)::numeric / count(*)) * 100)::int
      END
      FROM delivered
    ),
    'topEpis', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'name', t.name,
        'count', t.cnt,
        'percentage', CASE WHEN s.total_cnt > 0 THEN ROUND((t.cnt::numeric / s.total_cnt) * 100)::int ELSE 0 END
      )), '[]'::jsonb)
      FROM (SELECT * FROM item_totals LIMIT 5) t
      CROSS JOIN item_sum s
    )
  ) INTO v_almox;

  -- Resumo de conformidade ASO (agregado seguro mesmo para SITE_MANAGER sem expor linhas individuais)
  WITH active_w AS (
    SELECT id FROM public.workers
    WHERE deleted_at IS NULL
      AND upper(coalesce(status, 'ACTIVE')) IN ('ACTIVE', 'ATIVO')
      AND (p_site_id IS NULL OR current_site_id = p_site_id)
  ),
  latest_aso AS (
    SELECT DISTINCT ON (a.worker_id) a.worker_id, a.valid_until
    FROM public.worker_asos a
    WHERE a.voided_at IS NULL
    ORDER BY a.worker_id, a.issued_at DESC, a.created_at DESC
  )
  SELECT jsonb_build_object(
    'withoutAso', (SELECT count(*) FROM active_w w LEFT JOIN latest_aso l ON l.worker_id = w.id WHERE l.valid_until IS NULL),
    'expiredAso', (SELECT count(*) FROM active_w w JOIN latest_aso l ON l.worker_id = w.id WHERE l.valid_until < v_today),
    'expiringAso', (SELECT count(*) FROM active_w w JOIN latest_aso l ON l.worker_id = w.id WHERE l.valid_until >= v_today AND l.valid_until <= v_today + v_alert_days)
  ) INTO v_compliance;

  -- Entregas mensais últimos 6 meses (exatas, sem limit 300)
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'monthIndex', EXTRACT(MONTH FROM m.m_date)::int - 1,
    'year', EXTRACT(YEAR FROM m.m_date)::int,
    'count', (
      SELECT count(*)
      FROM public.epi_assignments ea
      JOIN public.workers w ON w.id = ea.worker_id AND w.deleted_at IS NULL
      JOIN public.epi_catalog ec ON ec.id = ea.catalog_id AND ec.deleted_at IS NULL
      WHERE ea.deleted_at IS NULL
        AND ea.assigned_at >= (m.m_date AT TIME ZONE 'America/Sao_Paulo')
        AND ea.assigned_at < ((m.m_date + interval '1 month') AT TIME ZONE 'America/Sao_Paulo')
        AND (p_site_id IS NULL OR COALESCE(ea.site_id, w.current_site_id) = p_site_id)
    )
  ) ORDER BY m.m_date), '[]'::jsonb)
  INTO v_monthly
  FROM generate_series(
    date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo') - interval '5 months',
    date_trunc('month', now() AT TIME ZONE 'America/Sao_Paulo'),
    interval '1 month'
  ) AS m(m_date);

  -- Últimas 5 entregas válidas
  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_recent
  FROM (
    SELECT ea.id,
           w.full_name AS worker_name,
           ec.name AS epi_name,
           ea.assigned_at,
           ea.returned_at
    FROM public.epi_assignments ea
    JOIN public.workers w ON w.id = ea.worker_id AND w.deleted_at IS NULL
    JOIN public.epi_catalog ec ON ec.id = ea.catalog_id AND ec.deleted_at IS NULL
    WHERE ea.deleted_at IS NULL
      AND (p_site_id IS NULL OR COALESCE(ea.site_id, w.current_site_id) = p_site_id)
    ORDER BY ea.assigned_at DESC
    LIMIT 5
  ) t;

  RETURN jsonb_build_object(
    'stats', v_stats,
    'almoxarifadoStats', v_almox,
    'asoSummary', v_compliance,
    'monthlyDeliveries', v_monthly,
    'recentDeliveries', v_recent
  );
END;
$function$;
