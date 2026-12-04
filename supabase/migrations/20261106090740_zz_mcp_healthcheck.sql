-- Espelho da migration aplicada direto em produção; NÃO reaplicar
CREATE OR REPLACE FUNCTION public.zz_mcp_healthcheck() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;
DROP FUNCTION public.zz_mcp_healthcheck();
