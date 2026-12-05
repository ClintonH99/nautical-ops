-- Exposes only the commercial mode so the public website and signed-out
-- onboarding show the same journey as vessel members. No write API.
BEGIN;
CREATE FUNCTION public.get_access_mode() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN nautical_access.is_free() THEN 'free' ELSE 'paid' END;
$$;
REVOKE ALL ON FUNCTION public.get_access_mode() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_access_mode() TO anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
