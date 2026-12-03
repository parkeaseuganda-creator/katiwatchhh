-- =====================================================================
-- REFERRAL PROGRAM: "Share KatiWatch, watch for free"
-- =====================================================================
-- 1 counted share = 1 free movie + 2 free episodes (amounts are passed in
-- from lib/referral-config.ts so they can change without a migration).
--
-- A share counts when a new visitor opens the sharer's ?ref= link. Visitors
-- are identified by a salted hash of IP + user agent (no raw IPs stored),
-- each visitor counts once per sharer, and a sharer earns from at most
-- p_daily_cap visitors per rolling 24h.
--
-- All writes go through the functions below, which only the service role
-- (our API routes) can execute. Users can only READ their own balance.
-- =====================================================================

CREATE TABLE IF NOT EXISTS referral_accounts (
  user_id          UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  code             TEXT NOT NULL UNIQUE,
  movie_credits    INTEGER NOT NULL DEFAULT 0 CHECK (movie_credits >= 0),
  episode_credits  INTEGER NOT NULL DEFAULT 0 CHECK (episode_credits >= 0),
  shares_credited  INTEGER NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS referral_visits (
  id            BIGSERIAL PRIMARY KEY,
  referrer_id   UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  visitor_hash  TEXT NOT NULL,
  credited      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (referrer_id, visitor_hash)
);
CREATE INDEX IF NOT EXISTS idx_referral_visits_referrer_time
  ON referral_visits (referrer_id, created_at DESC);

CREATE TABLE IF NOT EXISTS free_unlocks (
  id            BIGSERIAL PRIMARY KEY,
  user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  content_type  TEXT NOT NULL CHECK (content_type IN ('movie', 'episode')),
  content_key   TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, content_type, content_key)
);

-- ---------------------------------------------------------------------
-- RLS: read-own only. No insert/update/delete policies => only the
-- service role (which bypasses RLS) can write.
-- ---------------------------------------------------------------------
ALTER TABLE referral_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE referral_visits   ENABLE ROW LEVEL SECURITY;
ALTER TABLE free_unlocks      ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "referral_accounts_select_own" ON referral_accounts;
CREATE POLICY "referral_accounts_select_own" ON referral_accounts
  FOR SELECT USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "free_unlocks_select_own" ON free_unlocks;
CREATE POLICY "free_unlocks_select_own" ON free_unlocks
  FOR SELECT USING (auth.uid() = user_id);

-- ---------------------------------------------------------------------
-- ensure_referral_account: get (or create) a user's account + code
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ensure_referral_account(p_user UUID)
RETURNS referral_accounts
LANGUAGE plpgsql
AS $$
DECLARE
  acct      referral_accounts;
  new_code  TEXT;
  attempts  INT := 0;
BEGIN
  SELECT * INTO acct FROM referral_accounts WHERE user_id = p_user;
  IF FOUND THEN
    RETURN acct;
  END IF;

  LOOP
    attempts := attempts + 1;
    -- 8 hex chars, upper-cased: easy to read aloud, 4 billion combinations
    new_code := upper(substr(md5(random()::text || clock_timestamp()::text || p_user::text), 1, 8));
    BEGIN
      INSERT INTO referral_accounts (user_id, code) VALUES (p_user, new_code)
      RETURNING * INTO acct;
      RETURN acct;
    EXCEPTION WHEN unique_violation THEN
      -- Either the same user was created concurrently, or a code collision.
      SELECT * INTO acct FROM referral_accounts WHERE user_id = p_user;
      IF FOUND THEN
        RETURN acct;
      END IF;
      IF attempts >= 5 THEN
        RAISE;
      END IF;
    END;
  END LOOP;
END;
$$;

-- ---------------------------------------------------------------------
-- register_referrer_device: the sharer's own browser can never earn
-- for them (catches "log out and open my own link").
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.register_referrer_device(p_user UUID, p_visitor_hash TEXT)
RETURNS VOID
LANGUAGE sql
AS $$
  INSERT INTO referral_visits (referrer_id, visitor_hash, credited)
  VALUES (p_user, p_visitor_hash, FALSE)
  ON CONFLICT (referrer_id, visitor_hash) DO NOTHING;
$$;

-- ---------------------------------------------------------------------
-- record_referral_visit: count a link open, award credits if eligible.
-- Returns: credited | duplicate | self | daily_cap | invalid_code
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_referral_visit(
  p_code            TEXT,
  p_visitor_hash    TEXT,
  p_visitor_user    UUID,
  p_daily_cap       INT,
  p_movie_credits   INT,
  p_episode_credits INT
)
RETURNS TEXT
LANGUAGE plpgsql
AS $$
DECLARE
  ref_user     UUID;
  visit_id     BIGINT;
  today_count  INT;
BEGIN
  SELECT user_id INTO ref_user FROM referral_accounts WHERE code = upper(trim(p_code));
  IF ref_user IS NULL THEN
    RETURN 'invalid_code';
  END IF;

  IF p_visitor_user IS NOT NULL AND p_visitor_user = ref_user THEN
    RETURN 'self';
  END IF;

  INSERT INTO referral_visits (referrer_id, visitor_hash)
  VALUES (ref_user, p_visitor_hash)
  ON CONFLICT (referrer_id, visitor_hash) DO NOTHING
  RETURNING id INTO visit_id;

  IF visit_id IS NULL THEN
    RETURN 'duplicate';
  END IF;

  -- Lock the sharer's account so concurrent visits can't exceed the cap.
  PERFORM 1 FROM referral_accounts WHERE user_id = ref_user FOR UPDATE;

  SELECT count(*) INTO today_count
    FROM referral_visits
   WHERE referrer_id = ref_user
     AND credited
     AND created_at > NOW() - INTERVAL '24 hours';

  IF today_count >= p_daily_cap THEN
    RETURN 'daily_cap';
  END IF;

  UPDATE referral_visits SET credited = TRUE WHERE id = visit_id;

  UPDATE referral_accounts
     SET movie_credits   = movie_credits + p_movie_credits,
         episode_credits = episode_credits + p_episode_credits,
         shares_credited = shares_credited + 1,
         updated_at      = NOW()
   WHERE user_id = ref_user;

  RETURN 'credited';
END;
$$;

-- ---------------------------------------------------------------------
-- redeem_free_unlock: spend 1 credit to unlock one movie / episode.
-- Idempotent: unlocking something already unlocked costs nothing.
-- Returns JSON { status: unlocked | already_unlocked | no_credits | invalid_type,
--                movie_credits, episode_credits }
-- ---------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.redeem_free_unlock(
  p_user         UUID,
  p_content_type TEXT,
  p_content_key  TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  acct referral_accounts;
BEGIN
  IF p_content_type NOT IN ('movie', 'episode') THEN
    RETURN jsonb_build_object('status', 'invalid_type');
  END IF;

  SELECT * INTO acct FROM referral_accounts WHERE user_id = p_user FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM free_unlocks
     WHERE user_id = p_user AND content_type = p_content_type AND content_key = p_content_key
  ) THEN
    RETURN jsonb_build_object('status', 'already_unlocked',
      'movie_credits', COALESCE(acct.movie_credits, 0),
      'episode_credits', COALESCE(acct.episode_credits, 0));
  END IF;

  IF acct.user_id IS NULL
     OR (p_content_type = 'movie'   AND acct.movie_credits   < 1)
     OR (p_content_type = 'episode' AND acct.episode_credits < 1) THEN
    RETURN jsonb_build_object('status', 'no_credits',
      'movie_credits', COALESCE(acct.movie_credits, 0),
      'episode_credits', COALESCE(acct.episode_credits, 0));
  END IF;

  INSERT INTO free_unlocks (user_id, content_type, content_key)
  VALUES (p_user, p_content_type, p_content_key);

  UPDATE referral_accounts
     SET movie_credits   = movie_credits   - CASE WHEN p_content_type = 'movie'   THEN 1 ELSE 0 END,
         episode_credits = episode_credits - CASE WHEN p_content_type = 'episode' THEN 1 ELSE 0 END,
         updated_at      = NOW()
   WHERE user_id = p_user
  RETURNING * INTO acct;

  RETURN jsonb_build_object('status', 'unlocked',
    'movie_credits', acct.movie_credits,
    'episode_credits', acct.episode_credits);
END;
$$;

-- Only the server may call these.
REVOKE ALL ON FUNCTION public.ensure_referral_account(UUID)                            FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.register_referrer_device(UUID, TEXT)                     FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_referral_visit(TEXT, TEXT, UUID, INT, INT, INT)   FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.redeem_free_unlock(UUID, TEXT, TEXT)                     FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ensure_referral_account(UUID)                          TO service_role;
GRANT EXECUTE ON FUNCTION public.register_referrer_device(UUID, TEXT)                   TO service_role;
GRANT EXECUTE ON FUNCTION public.record_referral_visit(TEXT, TEXT, UUID, INT, INT, INT) TO service_role;
GRANT EXECUTE ON FUNCTION public.redeem_free_unlock(UUID, TEXT, TEXT)                   TO service_role;
