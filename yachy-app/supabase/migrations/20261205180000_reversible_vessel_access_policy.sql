BEGIN;

-- Only the database owner can change the commercial access policy. A missing
-- setting falls back to the existing paid rules.
CREATE SCHEMA nautical_access;
REVOKE ALL ON SCHEMA nautical_access FROM PUBLIC, anon, authenticated, service_role;
CREATE TABLE nautical_access.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  mode text NOT NULL CHECK (mode IN ('paid', 'free'))
);
REVOKE ALL ON nautical_access.settings FROM PUBLIC, anon, authenticated, service_role;
INSERT INTO nautical_access.settings (mode) VALUES ('paid');

CREATE FUNCTION nautical_access.is_free() RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM nautical_access.settings WHERE singleton AND mode = 'free');
$$;
REVOKE ALL ON FUNCTION nautical_access.is_free() FROM PUBLIC, anon, authenticated, service_role;

-- The app receives an access decision only for its registered session and
-- vessel. Paid clients use the existing projection of safe billing fields.
CREATE FUNCTION public.get_vessel_access_policy(p_vessel_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT public.current_session_has_device_access() OR NOT EXISTS (
    SELECT 1 FROM public.users WHERE id = auth.uid() AND vessel_id = p_vessel_id
  ) THEN
    RAISE EXCEPTION 'Vessel access unavailable' USING ERRCODE = '42501';
  END IF;
  IF nautical_access.is_free() THEN
    RETURN jsonb_build_object('mode', 'free');
  END IF;
  RETURN jsonb_build_object('mode', 'paid', 'subscription', (
    SELECT to_jsonb(entitlement) FROM public.get_vessel_subscription_entitlement(p_vessel_id) entitlement
  ));
END;
$$;
REVOKE ALL ON FUNCTION public.get_vessel_access_policy(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_vessel_access_policy(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.vessel_subscription_allows_access(target_vessel_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  subscription_row public.vessel_subscriptions%ROWTYPE;
  paid_through TIMESTAMPTZ;
  grace_through TIMESTAMPTZ;
BEGIN
  IF nautical_access.is_free() THEN RETURN TRUE; END IF;

  SELECT *
  INTO subscription_row
  FROM public.vessel_subscriptions
  WHERE vessel_id = target_vessel_id
  ORDER BY current_period_end DESC
  LIMIT 1;

  -- The overdue-payment restriction applies only to a vessel that previously
  -- had a paid subscription. A missing row is not proof of failed payment.
  IF NOT FOUND THEN
    RETURN TRUE;
  END IF;

  IF subscription_row.status = 'revoked' THEN
    RETURN FALSE;
  END IF;

  paid_through := subscription_row.current_period_end;
  IF paid_through > now() AND subscription_row.status <> 'past_due' THEN
    RETURN TRUE;
  END IF;

  -- A confirmed trial deadline grants no paid renewal time. Expired paid/legacy
  -- states still preserve existing behavior during provider uncertainty.
  IF subscription_row.payment_provider = 'paddle' AND subscription_row.status = 'trialing' THEN
    RETURN FALSE;
  END IF;
  IF subscription_row.status IN ('active', 'trialing') THEN
    RETURN TRUE;
  END IF;

  IF subscription_row.status = 'past_due' THEN
    grace_through := COALESCE(
      subscription_row.grace_period_end,
      paid_through + INTERVAL '16 days'
    );
    RETURN grace_through > now();
  END IF;

  RETURN FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.validate_vessel_invite_code(p_invite_code TEXT)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  target_vessel public.vessels%ROWTYPE;
  subscription_row public.vessel_subscriptions%ROWTYPE;
  member_count INTEGER;
  max_members INTEGER;
BEGIN
  SELECT * INTO target_vessel
  FROM public.vessels
  WHERE invite_code = upper(trim(p_invite_code))
  LIMIT 1;

  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid invite code'; END IF;
  IF target_vessel.invite_expiry < now() THEN RAISE EXCEPTION 'Invite code has expired'; END IF;

  IF nautical_access.is_free() THEN
    RETURN jsonb_build_object('id', target_vessel.id, 'name', target_vessel.name);
  END IF;

  SELECT * INTO subscription_row
  FROM public.vessel_subscriptions
  WHERE vessel_id = target_vessel.id
  ORDER BY current_period_end DESC
  LIMIT 1;

  IF NOT FOUND OR NOT public.vessel_subscription_allows_access(target_vessel.id) THEN
    RAISE EXCEPTION 'This vessel does not have an active subscription. Ask the Captain to subscribe before crew can join.';
  END IF;

  max_members := CASE subscription_row.plan_tier
    WHEN '1_5' THEN 5
    WHEN '6_10' THEN 10
    WHEN '11_15' THEN 15
    WHEN '16_25' THEN 25
    WHEN '26_40' THEN 40
    ELSE NULL
  END;

  IF max_members IS NOT NULL THEN
    SELECT count(*) INTO member_count FROM public.users WHERE vessel_id = target_vessel.id;
    IF member_count >= max_members THEN
      RAISE EXCEPTION 'This vessel has reached its crew limit of %. The Captain needs to upgrade the plan to add more crew.', max_members;
    END IF;
  END IF;

  RETURN jsonb_build_object('id', target_vessel.id, 'name', target_vessel.name);
END;
$$;

CREATE OR REPLACE FUNCTION public.get_web_offline_context(p_vessel_id uuid, p_device_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  actor uuid := auth.uid();
  sid uuid := nullif(auth.jwt()->>'session_id','')::uuid;
  access_end timestamptz;
  sub public.vessel_subscriptions%ROWTYPE;
BEGIN
  IF actor IS NULL OR sid IS NULL OR NOT EXISTS (
    SELECT 1 FROM auth.sessions WHERE id = sid AND user_id = actor AND (not_after IS NULL OR not_after > now())
  ) OR NOT public.current_user_can_access_vessel(p_vessel_id) OR NOT EXISTS (
    SELECT 1 FROM public.user_devices WHERE user_id = actor AND session_id = sid
      AND device_fingerprint = p_device_id AND revoked_at IS NULL AND platform = 'web'
  ) THEN RAISE EXCEPTION 'Current online access required' USING ERRCODE = '42501'; END IF;
  IF nautical_access.is_free() THEN
    access_end := now() + interval '168 hours';
  ELSE
    SELECT * INTO sub FROM public.vessel_subscriptions WHERE vessel_id = p_vessel_id
      ORDER BY current_period_end DESC LIMIT 1;
    IF NOT FOUND OR sub.status = 'revoked' THEN
      RAISE EXCEPTION 'Verified subscription required for offline access' USING ERRCODE = '42501';
    END IF;
    access_end := CASE WHEN sub.status = 'past_due' THEN coalesce(sub.grace_period_end,
      sub.current_period_end + interval '16 days') ELSE sub.current_period_end END;
    IF access_end IS NULL OR access_end <= now() THEN
      RAISE EXCEPTION 'Reconnect for subscription verification' USING ERRCODE = '42501';
    END IF;
  END IF;
  RETURN jsonb_build_object('userId',actor,'vesselId',p_vessel_id,'deviceId',p_device_id,
    'sessionId',sid,'iat',floor(extract(epoch FROM now())),
    'exp',floor(extract(epoch FROM least(now()+interval '168 hours',access_end))),
    'accessUntil',floor(extract(epoch FROM access_end)),
    'permissions',jsonb_build_object('fuelLogs',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read','create') END,
      'fuelTransfers',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read','create') END,
      'fuelEntries',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read','create') END,
      'fuelAdjustments',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE '[]'::jsonb END,
      'notes',jsonb_build_array('read','create','update'),
      'shoppingLists',jsonb_build_array('read','create','update'),
      'tasks',jsonb_build_array('read','create','update'),
      'trips',jsonb_build_array('read','create','update'),
      'maintenanceLogs',jsonb_build_array('read','create','update'),
      'pumpOutLogs',jsonb_build_array('read','create','update'),
      'generalWasteLogs',jsonb_build_array('read','create','update'),
      'uniforms',jsonb_build_array('read','create','update'),
      'inventory',jsonb_build_array('read','create','update'),
      'watchDutyChecks',jsonb_build_array('read','create','update'),
      'watchDuties',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END,
      'watchDutyRules',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END,
      'watchAssignments',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END,
      'seaMiles',jsonb_build_array('read','create','update'),
      'seaMilesReview',CASE WHEN public.current_user_is_captain_of(p_vessel_id) THEN jsonb_build_array('read','update') ELSE '[]'::jsonb END,
      'restEntries',jsonb_build_array('read','create','update'),
      'restReview',CASE WHEN public.current_user_is_captain_of(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE '[]'::jsonb END,
      'watchKeepingRules',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END,
      'watchKeeping',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') WHEN EXISTS(
        SELECT 1 FROM public.users u JOIN public.vessels v ON v.id=u.vessel_id WHERE u.id=actor AND u.role='CREW' AND v.id=p_vessel_id AND v.is_solo=TRUE
      ) THEN jsonb_build_array('read','create') ELSE jsonb_build_array('read') END,
      'crewLeave',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END,
      'preDepartureChecklists',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END,
      'yardJobs',jsonb_build_array('read','create','update'),
      'shipyardRecords',CASE WHEN public.current_user_is_captain_of(p_vessel_id) THEN jsonb_build_array('read','update') ELSE jsonb_build_array('read') END,
      'contractors',jsonb_build_array('read','create','update'),
      'rules',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END,
      'musterStations',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END,
      'safetyEquipment',CASE WHEN public.current_user_can_manage_vessel(p_vessel_id) OR EXISTS(
        SELECT 1 FROM public.users u WHERE u.id=actor AND u.role='CREW' AND u.vessel_id=p_vessel_id
      ) THEN jsonb_build_array('read','create','update') ELSE jsonb_build_array('read') END));
END;
$$;

NOTIFY pgrst, 'reload schema';
COMMIT;
