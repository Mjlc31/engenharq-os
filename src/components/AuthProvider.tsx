import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { Session, User } from '@supabase/supabase-js';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { UserPermissions, UserRole } from '../types';
import { ADMIN_PERMISSIONS, DEFAULT_PERMISSIONS, ALMOXARIFADO_PERMISSIONS } from '../services/rbacService';

export type { UserRole };

interface AuthContextType {
  session: Session | null;
  user: User | null;
  role: UserRole | null;
  customRole: string | null;
  permissions: UserPermissions | null;
  authError: string | null;
  retryProfileLoad: () => Promise<void>;
  signOut: () => Promise<void>;
  loading: boolean;
}

const AuthContext = createContext<AuthContextType>({
  session: null,
  user: null,
  role: null,
  customRole: null,
  permissions: null,
  authError: null,
  retryProfileLoad: async () => {},
  signOut: async () => {},
  loading: true,
});

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [role, setRole] = useState<UserRole | null>(null);
  const [customRole, setCustomRole] = useState<string | null>(null);
  const [permissions, setPermissions] = useState<UserPermissions | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const mountedRef = useRef(true);
  const lastUserIdRef = useRef<string | null>(null);

  const fetchUserPermissions = useCallback(async (userId: string) => {
    try {
      const fetchPromise = supabase
        .from('users')
        .select('role, custom_role, permissions, deleted_at')
        .eq('id', userId)
        .is('deleted_at', null)
        .maybeSingle();

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('timeout')), 4000)
      );

      const res = await Promise.race([fetchPromise, timeoutPromise]);
      if (!mountedRef.current) return;

      if (res.error) {
        throw res.error;
      }

      const data = res.data;
      if (!data || !data.role) {
        // Fail-closed: usuário sem perfil ativo em public.users não recebe permissões.
        setRole(null);
        setCustomRole(null);
        setPermissions(null);
        setAuthError('Perfil de usuário inativo ou não localizado. Contate o administrador.');
        return;
      }

      const dbRole = data.role as UserRole;
      setRole(dbRole);
      setCustomRole(data.custom_role || null);
      setAuthError(null);

      if (data.permissions) {
        setPermissions(data.permissions as unknown as UserPermissions);
        return;
      }

      if (dbRole === 'ADMIN') {
        setPermissions(ADMIN_PERMISSIONS);
      } else if (dbRole === 'ALMOXARIFADO') {
        setPermissions(ALMOXARIFADO_PERMISSIONS);
      } else {
        setPermissions(DEFAULT_PERMISSIONS);
      }
    } catch (e) {
      console.warn('Erro ao carregar permissões do usuário:', e);
      if (!mountedRef.current) return;
      // Fail-closed: em timeout/erro de rede não concede permissões implícitas.
      setRole(null);
      setCustomRole(null);
      setPermissions(null);
      setAuthError('Falha ao validar seu perfil e permissões no servidor. Verifique a conexão e tente novamente.');
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    const initAuth = async () => {
      try {
        const sessionPromise = supabase.auth.getSession();
        const timeoutPromise = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('timeout')), 4000)
        );

        const res = await Promise.race([sessionPromise, timeoutPromise]);
        const activeSession = res?.data?.session ?? null;

        if (!mountedRef.current) return;

        if (activeSession?.user?.id) {
          lastUserIdRef.current = activeSession.user.id;
          setSession(activeSession);
          setUser(activeSession.user);
          await fetchUserPermissions(activeSession.user.id);
        } else {
          lastUserIdRef.current = null;
          setSession(null);
          setUser(null);
          setRole(null);
          setCustomRole(null);
          setPermissions(null);
          setAuthError(null);
        }
      } catch (err) {
        console.warn('Erro ao inicializar auth:', err);
        if (!mountedRef.current) return;
        lastUserIdRef.current = null;
        setSession(null);
        setUser(null);
        setRole(null);
        setCustomRole(null);
        setPermissions(null);
      } finally {
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    };

    initAuth();

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, nextSession) => {
      if (!mountedRef.current) return;

      const nextUserId = nextSession?.user?.id ?? null;
      if (event === 'SIGNED_OUT' || (lastUserIdRef.current && nextUserId !== lastUserIdRef.current)) {
        queryClient.clear();
      }
      lastUserIdRef.current = nextUserId;

      setSession(nextSession);
      setUser(nextSession?.user ?? null);

      if (nextUserId) {
        await fetchUserPermissions(nextUserId);
      } else {
        setRole(null);
        setCustomRole(null);
        setPermissions(null);
        setAuthError(null);
      }
    });

    return () => {
      mountedRef.current = false;
      subscription.unsubscribe();
    };
  }, [fetchUserPermissions, queryClient]);

  const signOut = useCallback(async () => {
    queryClient.clear();
    try {
      localStorage.removeItem('offline_queue');
    } catch (err) {
      console.warn('Falha ao limpar fila offline no logout:', err);
    }
    lastUserIdRef.current = null;
    setRole(null);
    setCustomRole(null);
    setPermissions(null);
    setAuthError(null);
    setSession(null);
    setUser(null);
    await supabase.auth.signOut();
  }, [queryClient]);

  const retryProfileLoad = useCallback(async () => {
    if (!user?.id) return;
    setLoading(true);
    setAuthError(null);
    await fetchUserPermissions(user.id);
    if (mountedRef.current) {
      setLoading(false);
    }
  }, [user?.id, fetchUserPermissions]);

  return (
    <AuthContext.Provider value={{ session, user, role, customRole, permissions, authError, retryProfileLoad, signOut, loading }}>
      {children}
    </AuthContext.Provider>
  );
}

export const useAuth = () => useContext(AuthContext);
