-- Restrict Community consumer roles to intended read access.

REVOKE TRUNCATE, TRIGGER, REFERENCES
ON TABLE public.community_profiles
FROM anon, authenticated;
