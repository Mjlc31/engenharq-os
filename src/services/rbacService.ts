import { supabase } from '../lib/supabase';
import { User, UserPermissions, UserRole } from '../types';

export const DEFAULT_PERMISSIONS: UserPermissions = {
  dashboard: { view: true },
  cadastros: { view: true, create: false, edit: false, delete: false },
  estoque: { view: true, create: false, edit: false, descarte: false },
  operacoes: { entregas: true, transferencias_enviar: false, transferencias_receber: false },
  sst: { treinamentos: false, aso: false },
  relatorios: { ficha_epi: true, historico_financeiro: false, medidas_disciplinares: false },
  configuracoes: { gerenciar_usuarios: false }
};

export const ADMIN_PERMISSIONS: UserPermissions = {
  dashboard: { view: true },
  cadastros: { view: true, create: true, edit: true, delete: true },
  estoque: { view: true, create: true, edit: true, descarte: true },
  operacoes: { entregas: true, transferencias_enviar: true, transferencias_receber: true },
  sst: { treinamentos: true, aso: true },
  relatorios: { ficha_epi: true, historico_financeiro: true, medidas_disciplinares: true },
  configuracoes: { gerenciar_usuarios: true }
};

export const ALMOXARIFADO_PERMISSIONS: UserPermissions = {
  dashboard: { view: false },
  cadastros: { view: true, create: false, edit: false, delete: false },
  estoque: { view: true, create: true, edit: true, descarte: false },
  operacoes: { entregas: true, transferencias_enviar: true, transferencias_receber: true },
  sst: { treinamentos: false, aso: false },
  relatorios: { ficha_epi: false, historico_financeiro: false, medidas_disciplinares: false },
  configuracoes: { gerenciar_usuarios: false }
};

export const MANAGEMENT_ROLES: UserRole[] = ['ADMIN', 'SAFETY_ENGINEER', 'SITE_MANAGER'];
export const GOVERNANCE_ROLES: UserRole[] = ['ADMIN', 'SAFETY_ENGINEER'];
export const ALL_ROLES: UserRole[] = [...MANAGEMENT_ROLES, 'ALMOXARIFADO'];

export const ROLE_HIERARCHY: Record<UserRole, UserRole[]> = {
  ADMIN: ['ALMOXARIFADO', 'SITE_MANAGER', 'SAFETY_ENGINEER', 'ADMIN', 'VIEWER'],
  SAFETY_ENGINEER: ['ALMOXARIFADO', 'SITE_MANAGER', 'VIEWER'],
  SITE_MANAGER: [],
  ALMOXARIFADO: [],
  VIEWER: []
};

export function getManageableRoles(actorRole: UserRole | null | undefined): UserRole[] {
  if (!actorRole) return [];
  return ROLE_HIERARCHY[actorRole] ?? [];
}

export const ROLE_LABELS: Record<UserRole, string> = {
  ADMIN: 'Administrador',
  SAFETY_ENGINEER: 'Engenheiro SST',
  SITE_MANAGER: 'Encarregado / Obra',
  ALMOXARIFADO: 'Almoxarifado',
  VIEWER: 'Visualizador'
};

export const rbacService = {
  async fetchUsers() {
    const { data, error } = await supabase
      .from('users')
      .select('*')
      .is('deleted_at', null)
      .order('full_name');
    if (error) throw error;
    return (data || []) as User[];
  },

  async updateUserPermissions(
    userId: string,
    permissions: UserPermissions,
    role?: UserRole,
    custom_role?: string | null,
    full_name?: string
  ) {
    const updatePayload: Record<string, unknown> = { permissions, updated_at: new Date().toISOString() };
    if (role) updatePayload.role = role === 'VIEWER' ? 'SITE_MANAGER' : role;
    if (custom_role !== undefined) updatePayload.custom_role = custom_role;
    if (full_name) updatePayload.full_name = full_name;

    const { data, error } = await supabase
      .from('users')
      .update(updatePayload as never)
      .eq('id', userId)
      .select()
      .single();

    if (error) throw error;
    return data as User;
  },

  async createUser(payload: {
    email: string;
    full_name: string;
    role: UserRole;
    custom_role?: string | null;
    permissions?: UserPermissions;
    password: string;
  }) {
    if (!payload.password || payload.password.trim().length < 8) {
      throw new Error('A senha provisória precisa ter pelo menos 8 caracteres.');
    }

    const userPermissions = payload.permissions || (
      payload.role === 'ADMIN'
        ? ADMIN_PERMISSIONS
        : payload.role === 'SAFETY_ENGINEER'
          ? {
              ...ADMIN_PERMISSIONS,
              configuracoes: { gerenciar_usuarios: true }
            }
          : payload.role === 'ALMOXARIFADO'
            ? ALMOXARIFADO_PERMISSIONS
            : DEFAULT_PERMISSIONS
    );
    const dbRole = (payload.role === 'VIEWER' ? 'SITE_MANAGER' : payload.role);

    // Só via RPC: ela aplica a hierarquia (can_manage_role). Sem fallback de signUp, que burlava essa regra.
    const { data, error } = await supabase.rpc('admin_create_user', {
      new_email: payload.email.trim(),
      new_password: payload.password,
      new_full_name: payload.full_name.trim(),
      new_role: dbRole as Exclude<UserRole, 'VIEWER'>,
      new_custom_role: payload.custom_role ? payload.custom_role.trim() : undefined,
      new_permissions: userPermissions as never
    });
    if (error) throw error;
    if (data) return data as unknown as User;

    throw new Error('Não foi possível obter dados do usuário criado.');
  },

  async deactivateUser(userId: string) {
    const { data, error } = await supabase.rpc('admin_deactivate_user', {
      target_user_id: userId
    });
    if (error) throw error;
    return data;
  },

  // Fail-closed: sem objeto de permissões válido, nenhuma permissão é concedida.
  hasPermission(permissions: UserPermissions | undefined | null, moduleKey: string, actionKey: string = 'view'): boolean {
    if (!permissions) return false;
    const modulePerm = permissions[moduleKey];
    if (typeof modulePerm === 'boolean') return modulePerm;
    if (typeof modulePerm === 'object' && modulePerm !== null) {
      return !!modulePerm[actionKey];
    }
    return false;
  }
};
