-- =====================================================================================
-- Onda 1.1: Hardening de Segurança RBAC, RLS, Storage Privado, Evidências NR-6 e CPF
-- Resolve: P0-1, P0-3, P0-4, P0-5, P0-6, P2-1 e P3-2 (advisors)
-- =====================================================================================

-- -------------------------------------------------------------------------------------
-- 1. P0-1: Hierarquia estrita de perfis (SAFETY_ENGINEER não gerencia ADMIN/SAFETY_ENGINEER)
-- -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.can_manage_role(p_target public.user_role)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE public.current_user_role()
    WHEN 'ADMIN' THEN p_target IS NOT NULL
    WHEN 'SAFETY_ENGINEER' THEN p_target IN ('SITE_MANAGER'::public.user_role, 'ALMOXARIFADO'::public.user_role)
    ELSE false
  END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_role_escalation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role AND auth.role() = 'authenticated' THEN
    IF NEW.id = auth.uid() THEN
      RAISE EXCEPTION 'Você não pode alterar seu próprio perfil de acesso.';
    END IF;
    IF NOT (public.can_manage_role(OLD.role) AND public.can_manage_role(NEW.role)) THEN
      RAISE EXCEPTION 'Não autorizado a alterar o perfil deste usuário.';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

-- -------------------------------------------------------------------------------------
-- 2. P0-4: Helper central de autorização para RPCs SECURITY DEFINER
-- -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION private.assert_operator_permission(
  p_module text DEFAULT NULL,
  p_action text DEFAULT NULL,
  p_allowed_roles public.user_role[] DEFAULT ARRAY['ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO']::public.user_role[],
  p_default_roles public.user_role[] DEFAULT ARRAY['ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO']::public.user_role[]
)
RETURNS TABLE (actor_id uuid, actor_name text, actor_role public.user_role)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user record;
  v_has_explicit boolean;
BEGIN
  SELECT u.id, COALESCE(NULLIF(btrim(u.full_name), ''), u.email) AS display_name, u.email, u.role, u.permissions
  INTO v_user
  FROM public.users u
  WHERE u.id = auth.uid()
    AND u.deleted_at IS NULL;

  IF NOT FOUND OR NOT (v_user.role = ANY(p_allowed_roles)) THEN
    RAISE EXCEPTION 'Acesso negado: perfil sem permissão para esta operação.';
  END IF;

  IF v_user.role <> 'ADMIN' AND p_module IS NOT NULL AND p_action IS NOT NULL THEN
    IF v_user.permissions IS NOT NULL AND (v_user.permissions -> p_module) ? p_action THEN
      v_has_explicit := COALESCE((v_user.permissions -> p_module ->> p_action)::boolean, false);
      IF NOT v_has_explicit THEN
        RAISE EXCEPTION 'Acesso negado: permissão %.% desabilitada para seu usuário.', p_module, p_action;
      END IF;
    ELSIF NOT (v_user.role = ANY(p_default_roles)) THEN
      RAISE EXCEPTION 'Acesso negado: perfil % sem permissão padrão para %.%.', v_user.role, p_module, p_action;
    END IF;
  END IF;

  actor_id := v_user.id;
  actor_name := COALESCE(v_user.email, v_user.display_name);
  actor_role := v_user.role;
  RETURN NEXT;
END;
$function$;

REVOKE ALL ON FUNCTION private.assert_operator_permission(text, text, public.user_role[], public.user_role[]) FROM PUBLIC, anon, authenticated;

-- -------------------------------------------------------------------------------------
-- 3. P0-3 & P3-2: Políticas RLS estritas (saúde, disciplina, treinamentos, users, comandas)
-- -------------------------------------------------------------------------------------

-- 3.1 worker_asos (LGPD Art. 5 II: leitura/escrita apenas ADMIN e SAFETY_ENGINEER)
DROP POLICY IF EXISTS "Auth full access worker_asos" ON public.worker_asos;
DROP POLICY IF EXISTS "Governança lê ASO" ON public.worker_asos;
DROP POLICY IF EXISTS "Governança cria ASO" ON public.worker_asos;
DROP POLICY IF EXISTS "Governança atualiza ASO" ON public.worker_asos;
DROP POLICY IF EXISTS "Governança exclui ASO" ON public.worker_asos;

CREATE POLICY "Governança lê ASO" ON public.worker_asos
  FOR SELECT TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança cria ASO" ON public.worker_asos
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança atualiza ASO" ON public.worker_asos
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança exclui ASO" ON public.worker_asos
  FOR DELETE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

-- 3.2 disciplinary_records (leitura/escrita direta apenas ADMIN e SAFETY_ENGINEER; extravio cria via RPC)
DROP POLICY IF EXISTS "Auth full access disciplinary_records" ON public.disciplinary_records;
DROP POLICY IF EXISTS "Governança lê medidas disciplinares" ON public.disciplinary_records;
DROP POLICY IF EXISTS "Governança cria medidas disciplinares" ON public.disciplinary_records;
DROP POLICY IF EXISTS "Governança atualiza medidas disciplinares" ON public.disciplinary_records;
DROP POLICY IF EXISTS "Governança exclui medidas disciplinares" ON public.disciplinary_records;

CREATE POLICY "Governança lê medidas disciplinares" ON public.disciplinary_records
  FOR SELECT TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança cria medidas disciplinares" ON public.disciplinary_records
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança atualiza medidas disciplinares" ON public.disciplinary_records
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança exclui medidas disciplinares" ON public.disciplinary_records
  FOR DELETE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

-- 3.3 worker_trainings e training_catalog (leitura MANAGEMENT_ROLES, escrita GOVERNANCE_ROLES)
DROP POLICY IF EXISTS "Auth full access worker_trainings" ON public.worker_trainings;
DROP POLICY IF EXISTS "Gestão lê treinamentos" ON public.worker_trainings;
DROP POLICY IF EXISTS "Governança cria treinamentos" ON public.worker_trainings;
DROP POLICY IF EXISTS "Governança atualiza treinamentos" ON public.worker_trainings;
DROP POLICY IF EXISTS "Governança exclui treinamentos" ON public.worker_trainings;

CREATE POLICY "Gestão lê treinamentos" ON public.worker_trainings
  FOR SELECT TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));

CREATE POLICY "Governança cria treinamentos" ON public.worker_trainings
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança atualiza treinamentos" ON public.worker_trainings
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança exclui treinamentos" ON public.worker_trainings
  FOR DELETE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

DROP POLICY IF EXISTS "Auth full access training_catalog" ON public.training_catalog;
DROP POLICY IF EXISTS "Gestão lê catálogo de treinamentos" ON public.training_catalog;
DROP POLICY IF EXISTS "Governança cria catálogo de treinamentos" ON public.training_catalog;
DROP POLICY IF EXISTS "Governança atualiza catálogo de treinamentos" ON public.training_catalog;
DROP POLICY IF EXISTS "Governança exclui catálogo de treinamentos" ON public.training_catalog;

CREATE POLICY "Gestão lê catálogo de treinamentos" ON public.training_catalog
  FOR SELECT TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));

CREATE POLICY "Governança cria catálogo de treinamentos" ON public.training_catalog
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança atualiza catálogo de treinamentos" ON public.training_catalog
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

CREATE POLICY "Governança exclui catálogo de treinamentos" ON public.training_catalog
  FOR DELETE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER'));

-- 3.4 almoxarifado_orders (apenas operadores ativos ALL_ROLES)
DROP POLICY IF EXISTS "Authenticated full access on almoxarifado_orders" ON public.almoxarifado_orders;
DROP POLICY IF EXISTS "Operadores leem comandas" ON public.almoxarifado_orders;
DROP POLICY IF EXISTS "Operadores criam comandas" ON public.almoxarifado_orders;
DROP POLICY IF EXISTS "Operadores atualizam comandas" ON public.almoxarifado_orders;

CREATE POLICY "Operadores leem comandas" ON public.almoxarifado_orders
  FOR SELECT TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO'));

CREATE POLICY "Operadores criam comandas" ON public.almoxarifado_orders
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO'));

CREATE POLICY "Operadores atualizam comandas" ON public.almoxarifado_orders
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO'));

-- 3.5 users (SELECT restrito ao próprio registro ou governança + fix auth_rls_initplan)
DROP POLICY IF EXISTS "Users can view all users" ON public.users;
DROP POLICY IF EXISTS "Users view self or governance" ON public.users;
CREATE POLICY "Users view self or governance" ON public.users
  FOR SELECT TO authenticated
  USING (
    id = (SELECT auth.uid())
    OR (SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER')
  );

DROP POLICY IF EXISTS "Admins can insert users" ON public.users;
CREATE POLICY "Admins can insert users" ON public.users
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) = 'ADMIN');

-- 3.6 Consolidar multiple_permissive_policies em companies, epi_catalog, worker_roles, worker_roles_history
DROP POLICY IF EXISTS "Companies editable by admin" ON public.companies;
CREATE POLICY "Companies insert by admin" ON public.companies
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) = 'ADMIN');
CREATE POLICY "Companies update by admin" ON public.companies
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) = 'ADMIN')
  WITH CHECK ((SELECT public.current_user_role()) = 'ADMIN');
CREATE POLICY "Companies delete by admin" ON public.companies
  FOR DELETE TO authenticated
  USING ((SELECT public.current_user_role()) = 'ADMIN');

DROP POLICY IF EXISTS "Admins and Engineers can manage EPI catalog" ON public.epi_catalog;
-- Almoxarifado também cadastra e edita itens (sem descarte/exclusão administrativa)
CREATE POLICY "Operators insert EPI catalog" ON public.epi_catalog
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO'));
CREATE POLICY "Operators update EPI catalog" ON public.epi_catalog
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER', 'ALMOXARIFADO'));
CREATE POLICY "Management delete EPI catalog" ON public.epi_catalog
  FOR DELETE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));

DROP POLICY IF EXISTS "Admins and Engineers can manage worker roles" ON public.worker_roles;
CREATE POLICY "Management insert worker roles" ON public.worker_roles
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));
CREATE POLICY "Management update worker roles" ON public.worker_roles
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));
CREATE POLICY "Management delete worker roles" ON public.worker_roles
  FOR DELETE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));

DROP POLICY IF EXISTS "Admins and Engineers can manage worker roles history" ON public.worker_roles_history;
CREATE POLICY "Management insert worker roles history" ON public.worker_roles_history
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));
CREATE POLICY "Management update worker roles history" ON public.worker_roles_history
  FOR UPDATE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'))
  WITH CHECK ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));
CREATE POLICY "Management delete worker roles history" ON public.worker_roles_history
  FOR DELETE TO authenticated
  USING ((SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'));

-- -------------------------------------------------------------------------------------
-- 4. P0-5: Buckets privados no Storage + limites de tamanho e MIME + políticas por bucket
-- -------------------------------------------------------------------------------------
UPDATE storage.buckets
SET public = false,
    file_size_limit = 10485760,
    allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp', 'application/pdf']
WHERE id IN ('epi-evidence', 'epi-receipts', 'sst-evidence', 'worker-photos');

UPDATE storage.buckets
SET public = true,
    file_size_limit = 10485760,
    allowed_mime_types = ARRAY['image/png', 'image/jpeg', 'image/webp']
WHERE id IN ('app-images', 'epi-images', 'site-images', 'system-assets');

DROP POLICY IF EXISTS "allow_public_reads_all_buckets" ON storage.objects;
DROP POLICY IF EXISTS "allow_authenticated_uploads_all_buckets" ON storage.objects;
DROP POLICY IF EXISTS "allow_authenticated_updates_all_buckets" ON storage.objects;
DROP POLICY IF EXISTS "allow_authenticated_deletes_all_buckets" ON storage.objects;
DROP POLICY IF EXISTS "Public Access" ON storage.objects;
DROP POLICY IF EXISTS "Auth Insert" ON storage.objects;
DROP POLICY IF EXISTS "Public Access site-images" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can upload site-images" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can update site-images" ON storage.objects;
DROP POLICY IF EXISTS "Authenticated users can delete site-images" ON storage.objects;

-- Leitura pública apenas nos buckets de catálogo/imagens de obra/sistema
CREATE POLICY "Public read asset buckets" ON storage.objects
  FOR SELECT TO public
  USING (bucket_id = ANY (ARRAY['app-images', 'epi-images', 'site-images', 'system-assets']));

-- Leitura autenticada de evidências operacionais e fotos de trabalhadores
CREATE POLICY "Operators read operational private buckets" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = ANY (ARRAY['epi-evidence', 'epi-receipts', 'worker-photos'])
    AND (SELECT public.current_user_role()) IS NOT NULL
  );

-- Leitura de documentos SST (ASO/Treinamentos/Medidas) restrita à Gestão/SST
CREATE POLICY "Management read sst-evidence" ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'sst-evidence'
    AND (SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER')
  );

-- Upload autenticado por bucket com verificação de papel
CREATE POLICY "Operators insert operational and asset buckets" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = ANY (ARRAY['app-images', 'epi-images', 'site-images', 'epi-evidence', 'epi-receipts', 'worker-photos'])
    AND (SELECT public.current_user_role()) IS NOT NULL
  );

CREATE POLICY "Management insert sst-evidence" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'sst-evidence'
    AND (SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER')
  );

CREATE POLICY "Governance insert system-assets" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'system-assets'
    AND (SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER')
  );

-- Update/Delete apenas em buckets não-imútaveis (evidências continuam protegidas pelas RESTRICTIVE policies)
CREATE POLICY "Operators update asset buckets" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = ANY (ARRAY['app-images', 'epi-images', 'site-images'])
    AND (SELECT public.current_user_role()) IS NOT NULL
  )
  WITH CHECK (
    bucket_id = ANY (ARRAY['app-images', 'epi-images', 'site-images'])
    AND (SELECT public.current_user_role()) IS NOT NULL
  );

CREATE POLICY "Governance update system-assets" ON storage.objects
  FOR UPDATE TO authenticated
  USING (
    bucket_id = 'system-assets'
    AND (SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER')
  )
  WITH CHECK (
    bucket_id = 'system-assets'
    AND (SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER')
  );

CREATE POLICY "Operators delete asset buckets" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = ANY (ARRAY['app-images', 'epi-images', 'site-images'])
    AND (SELECT public.current_user_role()) IS NOT NULL
  );

CREATE POLICY "Governance delete system-assets" ON storage.objects
  FOR DELETE TO authenticated
  USING (
    bucket_id = 'system-assets'
    AND (SELECT public.current_user_role()) IN ('ADMIN', 'SAFETY_ENGINEER')
  );

-- -------------------------------------------------------------------------------------
-- 5. P0-6: Evidência obrigatória NR-6 em epi_assignments + bloqueio definitivo de base64
-- -------------------------------------------------------------------------------------
ALTER TABLE public.epi_assignments VALIDATE CONSTRAINT epi_assignments_signature_not_base64;
ALTER TABLE public.epi_assignments VALIDATE CONSTRAINT epi_assignments_return_signature_not_base64;

ALTER TABLE public.workers DROP CONSTRAINT IF EXISTS workers_reference_photo_not_base64;
ALTER TABLE public.workers
  ADD CONSTRAINT workers_reference_photo_not_base64
  CHECK (reference_photo_url IS NULL OR reference_photo_url NOT LIKE 'data:%');

CREATE OR REPLACE FUNCTION private.enforce_assignment_evidence()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_item_type text;
BEGIN
  IF NEW.digital_signature_url LIKE 'data:%' OR NEW.return_signature_url LIKE 'data:%' THEN
    RAISE EXCEPTION 'Assinaturas devem ser armazenadas no Storage, nunca em base64.';
  END IF;

  SELECT item_type INTO v_item_type FROM public.epi_catalog WHERE id = NEW.catalog_id;

  IF TG_OP = 'INSERT' AND COALESCE(v_item_type, 'EPI') <> 'MATERIAL' THEN
    IF NULLIF(btrim(NEW.digital_signature_url), '') IS NULL
       AND NULLIF(btrim(NEW.audit_selfie_url), '') IS NULL THEN
      RAISE EXCEPTION 'NR-6: entrega de EPI exige assinatura digital ou selfie de evidência.';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_assignment_evidence ON public.epi_assignments;
CREATE TRIGGER trg_enforce_assignment_evidence
  BEFORE INSERT OR UPDATE ON public.epi_assignments
  FOR EACH ROW EXECUTE FUNCTION private.enforce_assignment_evidence();

-- -------------------------------------------------------------------------------------
-- 6. P2-1: Validação completa de CPF (Módulo 11) no PostgreSQL
-- -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_valid_cpf(cpf text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
  d text;
  i integer;
  sum1 integer := 0;
  sum2 integer := 0;
  rem1 integer;
  rem2 integer;
BEGIN
  IF cpf IS NULL THEN
    RETURN false;
  END IF;
  d := regexp_replace(cpf, '\D', '', 'g');
  IF length(d) <> 11 THEN
    RETURN false;
  END IF;
  IF d ~ '^(\d)\1{10}$' THEN
    RETURN false;
  END IF;

  FOR i IN 1..9 LOOP
    sum1 := sum1 + (substr(d, i, 1)::integer * (11 - i));
  END LOOP;
  rem1 := (sum1 * 10) % 11;
  IF rem1 = 10 THEN rem1 := 0; END IF;
  IF rem1 <> substr(d, 10, 1)::integer THEN
    RETURN false;
  END IF;

  FOR i IN 1..10 LOOP
    sum2 := sum2 + (substr(d, i, 1)::integer * (12 - i));
  END LOOP;
  rem2 := (sum2 * 10) % 11;
  IF rem2 = 10 THEN rem2 := 0; END IF;
  RETURN rem2 = substr(d, 11, 1)::integer;
END;
$function$;

-- -------------------------------------------------------------------------------------
-- 7. P3-2: Índices cobrindo as 4 Foreign Keys sem índice
-- -------------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_disciplinary_records_voided_by ON public.disciplinary_records(voided_by);
CREATE INDEX IF NOT EXISTS idx_epi_assignments_returned_by ON public.epi_assignments(returned_by);
CREATE INDEX IF NOT EXISTS idx_worker_asos_voided_by ON public.worker_asos(voided_by);
CREATE INDEX IF NOT EXISTS idx_worker_trainings_voided_by ON public.worker_trainings(voided_by);
