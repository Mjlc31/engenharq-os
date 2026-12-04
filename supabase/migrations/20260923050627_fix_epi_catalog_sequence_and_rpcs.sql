-- Espelho da migration aplicada direto em produção; NÃO reaplicar
CREATE SEQUENCE IF NOT EXISTS epi_code_seq;

CREATE OR REPLACE FUNCTION public.bulk_assign_epis(p_worker_id UUID, p_assignments JSONB)
RETURNS BOOLEAN AS $$
DECLARE
  v_assignment JSONB;
  v_catalog_id UUID;
  v_qty INTEGER;
BEGIN
  FOR v_assignment IN SELECT * FROM jsonb_array_elements(p_assignments)
  LOOP
    v_catalog_id := (v_assignment->>'catalog_id')::UUID;
    IF v_catalog_id IS NULL THEN
        v_catalog_id := (v_assignment->>'epi_id')::UUID; -- fallback for old payload
    END IF;
    v_qty := COALESCE((v_assignment->>'quantity')::INTEGER, 1);
    
    PERFORM public.assign_epi(p_worker_id, v_catalog_id, v_qty);
  END LOOP;

  RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

CREATE OR REPLACE FUNCTION public.assign_epi(p_worker_id UUID, p_catalog_id UUID, p_quantity INTEGER DEFAULT 1)
RETURNS BOOLEAN AS $$
DECLARE
  v_current_stock INTEGER;
BEGIN
  IF p_quantity <= 0 THEN
    RAISE EXCEPTION 'A quantidade deve ser maior que zero.';
  END IF;

  SELECT current_stock INTO v_current_stock FROM public.epi_catalog WHERE id = p_catalog_id;
  IF v_current_stock < p_quantity THEN
    RAISE EXCEPTION 'Estoque insuficiente no catálogo %.', p_catalog_id;
  END IF;

  FOR i IN 1..p_quantity LOOP
    INSERT INTO public.epi_assignments (catalog_id, worker_id, condition_on_delivery)
    VALUES (p_catalog_id, p_worker_id, 'GOOD'::item_condition);
  END LOOP;

  UPDATE public.epi_catalog
  SET current_stock = current_stock - p_quantity
  WHERE id = p_catalog_id;

  RETURN TRUE;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
