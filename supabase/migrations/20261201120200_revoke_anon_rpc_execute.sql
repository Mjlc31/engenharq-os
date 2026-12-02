-- Revoga EXECUTE de PUBLIC/anon nas RPCs SECURITY DEFINER criadas/recriadas em 20261201120100
REVOKE EXECUTE ON FUNCTION public.discard_epi(uuid, integer, text, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.discard_epi(uuid, integer, text, text, uuid) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.assign_epi(uuid, uuid, integer, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.assign_epi(uuid, uuid, integer, text, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.return_epi(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.return_epi(uuid, text, text, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.replace_epi_atomic(uuid, uuid, uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.replace_epi_atomic(uuid, uuid, uuid, text, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.register_epi_loss_atomic(uuid, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.register_epi_loss_atomic(uuid, text, text, text, text) TO authenticated;

REVOKE EXECUTE ON FUNCTION public.get_dashboard_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_dashboard_summary(uuid) TO authenticated;
