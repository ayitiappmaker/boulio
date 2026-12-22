BEGIN;

CREATE TABLE public.commercial_agent_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  operator_account_id uuid NOT NULL REFERENCES public.commercial_accounts(id) ON DELETE RESTRICT,
  invited_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  recipient_email text NOT NULL,
  display_name text NOT NULL,
  token_digest text NOT NULL UNIQUE CHECK (token_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz NOT NULL,
  delivery_status text NOT NULL DEFAULT 'sending'
    CHECK (delivery_status IN ('sending', 'sent', 'failed', 'unknown', 'accepted')),
  consumed_at timestamptz,
  membership_id uuid UNIQUE REFERENCES public.commercial_memberships(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (recipient_email = lower(trim(recipient_email)) AND length(recipient_email) <= 254),
  CHECK (length(trim(display_name)) BETWEEN 1 AND 120)
);
CREATE UNIQUE INDEX commercial_agent_invitation_open_email
  ON public.commercial_agent_invitations(operator_account_id, recipient_email)
  WHERE consumed_at IS NULL AND delivery_status IN ('sending', 'sent', 'unknown');
CREATE INDEX commercial_agent_invitation_account_idx
  ON public.commercial_agent_invitations(operator_account_id, created_at DESC);

ALTER TABLE public.commercial_agent_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.commercial_agent_invitations FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.commercial_agent_invitations TO service_role;

CREATE FUNCTION public.commercial_create_agent_invitation(
  p_owner_id uuid, p_account_id uuid, p_email text, p_name text, p_token_digest text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text := lower(trim(p_email));
  v_name text := trim(p_name);
  v_old public.commercial_agent_invitations%ROWTYPE;
  v_id uuid;
BEGIN
  IF p_owner_id IS NULL OR p_account_id IS NULL OR p_email IS NULL OR p_name IS NULL
     OR p_token_digest IS NULL OR p_token_digest !~ '^[0-9a-f]{64}$'
     OR length(v_email) > 254 OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
     OR length(v_name) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'INVALID_AGENT_INVITATION' USING ERRCODE = '22023';
  END IF;
  PERFORM 1 FROM public.commercial_accounts a
  JOIN public.commercial_memberships m ON m.account_id = a.id
  WHERE a.id = p_account_id AND a.account_type = 'operator' AND a.status = 'active'
    AND m.user_id = p_owner_id AND m.role = 'owner' AND m.status = 'active'
  FOR UPDATE OF a;
  IF NOT FOUND THEN RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED' USING ERRCODE = '42501'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.commercial_memberships m JOIN auth.users u ON u.id = m.user_id
    WHERE m.account_id = p_account_id AND lower(u.email) = v_email
  ) THEN RAISE EXCEPTION 'AGENT_ALREADY_MEMBER' USING ERRCODE = '23505'; END IF;
  SELECT * INTO v_old FROM public.commercial_agent_invitations
  WHERE operator_account_id = p_account_id AND recipient_email = v_email
    AND consumed_at IS NULL AND delivery_status IN ('sending', 'sent', 'unknown') FOR UPDATE;
  IF FOUND AND v_old.expires_at > now() THEN
    RAISE EXCEPTION 'AGENT_INVITATION_EXISTS' USING ERRCODE = '23505';
  END IF;
  IF FOUND THEN
    UPDATE public.commercial_agent_invitations SET delivery_status = 'failed', updated_at = now()
    WHERE id = v_old.id;
  END IF;
  INSERT INTO public.commercial_agent_invitations(
    operator_account_id, invited_by, recipient_email, display_name, token_digest, expires_at
  ) VALUES (p_account_id, p_owner_id, v_email, v_name, p_token_digest, now() + interval '7 days')
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

CREATE FUNCTION public.commercial_set_agent_invitation_delivery(
  p_invitation_id uuid, p_status text
) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_status NOT IN ('sent', 'failed', 'unknown') THEN
    RAISE EXCEPTION 'INVALID_DELIVERY_STATUS' USING ERRCODE = '22023';
  END IF;
  UPDATE public.commercial_agent_invitations SET delivery_status = p_status, updated_at = now()
  WHERE id = p_invitation_id AND consumed_at IS NULL AND delivery_status = 'sending';
  IF NOT FOUND THEN RAISE EXCEPTION 'INVITATION_STATE_CHANGED' USING ERRCODE = '40001'; END IF;
END $$;

CREATE FUNCTION public.commercial_accept_agent_invitation(
  p_user_id uuid, p_token_digest text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_inv public.commercial_agent_invitations%ROWTYPE;
  v_email text;
  v_confirmed_at timestamptz;
  v_membership_id uuid;
BEGIN
  IF p_user_id IS NULL OR p_token_digest IS NULL OR p_token_digest !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'INVALID_AGENT_INVITATION' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_inv FROM public.commercial_agent_invitations
  WHERE token_digest = p_token_digest;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'AGENT_INVITATION_UNAVAILABLE'
      USING ERRCODE = '42501';
  END IF;

  PERFORM 1 FROM public.commercial_accounts
  WHERE id = v_inv.operator_account_id
    AND account_type = 'operator'
    AND status = 'active'
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'OPERATOR_ACCOUNT_UNAVAILABLE'
      USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv FROM public.commercial_agent_invitations
  WHERE token_digest = p_token_digest FOR UPDATE;
  IF NOT FOUND OR v_inv.consumed_at IS NOT NULL OR v_inv.expires_at <= now()
     OR v_inv.delivery_status NOT IN ('sending', 'sent', 'unknown') THEN
    RAISE EXCEPTION 'AGENT_INVITATION_UNAVAILABLE' USING ERRCODE = '42501';
  END IF;
  SELECT lower(email), email_confirmed_at INTO v_email, v_confirmed_at
  FROM auth.users WHERE id = p_user_id;
  IF v_confirmed_at IS NULL OR v_email IS DISTINCT FROM v_inv.recipient_email THEN
    RAISE EXCEPTION 'AGENT_INVITATION_EMAIL_MISMATCH' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (SELECT 1 FROM public.commercial_memberships
             WHERE account_id = v_inv.operator_account_id AND user_id = p_user_id) THEN
    RAISE EXCEPTION 'AGENT_ALREADY_MEMBER' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.commercial_memberships(account_id, user_id, role, status, account_type)
  VALUES (v_inv.operator_account_id, p_user_id, 'agent', 'pending', 'operator')
  RETURNING id INTO v_membership_id;
  INSERT INTO public.commercial_agents(operator_account_id, membership_id, display_name, status)
  VALUES (v_inv.operator_account_id, v_membership_id, v_inv.display_name, 'pending');
  UPDATE public.commercial_agent_invitations
  SET consumed_at = now(), membership_id = v_membership_id, delivery_status = 'accepted', updated_at = now()
  WHERE id = v_inv.id;
  RETURN v_inv.operator_account_id;
END $$;

CREATE FUNCTION public.commercial_list_agent_invitations(p_account_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_result jsonb;
BEGIN
  IF NOT public.commercial_has_access(p_account_id, true)
     OR NOT EXISTS (SELECT 1 FROM public.commercial_accounts a
                    WHERE a.id = p_account_id AND a.account_type = 'operator') THEN
    RAISE EXCEPTION 'COMMERCIAL_OWNER_REQUIRED' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
    'pending_count', (SELECT count(*) FROM public.commercial_agent_invitations i
      WHERE i.operator_account_id = p_account_id AND i.consumed_at IS NULL
        AND i.expires_at > now() AND i.delivery_status IN ('sending','sent','unknown')),
    'items', COALESCE((SELECT jsonb_agg(to_jsonb(r)) FROM (
      SELECT i.id, i.recipient_email, i.display_name, i.created_at, i.expires_at, i.delivery_status
      FROM public.commercial_agent_invitations i
      WHERE i.operator_account_id = p_account_id AND i.consumed_at IS NULL
      ORDER BY i.created_at DESC LIMIT 100
    ) r), '[]'::jsonb)
  ) INTO v_result;
  RETURN v_result;
END $$;

REVOKE ALL ON FUNCTION public.commercial_create_agent_invitation(uuid,uuid,text,text,text), public.commercial_set_agent_invitation_delivery(uuid,text), public.commercial_accept_agent_invitation(uuid,text), public.commercial_list_agent_invitations(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.commercial_create_agent_invitation(uuid,uuid,text,text,text), public.commercial_set_agent_invitation_delivery(uuid,text), public.commercial_accept_agent_invitation(uuid,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.commercial_list_agent_invitations(uuid) TO authenticated;

COMMIT;
