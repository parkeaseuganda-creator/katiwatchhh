-- =====================================================================
-- PAYMENT HARDENING
-- =====================================================================
-- Apply BEFORE deploying the matching application code (it writes the
-- new makypay_transactions.plan_id column and calls
-- activate_makypay_transaction).
--
-- 1. Drop legacy permissive policies. Postgres OR-combines permissive
--    policies, so the stricter ones added in 20260812000001_enhance_rls.sql
--    did nothing while these older USING (true) policies still existed
--    under their original names.
-- 2. Stop users from editing their own subscription columns. The
--    profiles_update_own policy allows updating ANY column of your own row,
--    so anyone could run, from the browser console:
--      supabase.from('profiles').update({ subscription_expiry_date: '2099-01-01' })
-- 3. Add plan_id / activated_at to transactions and a single atomic,
--    idempotent activation function shared by the webhook and /complete.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Legacy permissive policies
-- ---------------------------------------------------------------------
DROP POLICY IF EXISTS "Users can update own profile"                ON profiles;
DROP POLICY IF EXISTS "Service role full access to plans"           ON plans;
DROP POLICY IF EXISTS "plans_service_role_all"                      ON plans;
DROP POLICY IF EXISTS "Service role can insert subscriptions"       ON subscriptions;
DROP POLICY IF EXISTS "subscriptions_service_insert"                ON subscriptions;
DROP POLICY IF EXISTS "Service role can insert transactions"        ON makypay_transactions;
DROP POLICY IF EXISTS "Service role can update transactions"        ON makypay_transactions;
DROP POLICY IF EXISTS "Service role can insert makypay transactions" ON makypay_transactions;
DROP POLICY IF EXISTS "Service role can update makypay transactions" ON makypay_transactions;

-- Re-create the strict write policies in case enhance_rls was never applied.
-- (The service role bypasses RLS anyway; these only matter for anon/authenticated.)
DROP POLICY IF EXISTS "makypay_service_insert" ON makypay_transactions;
DROP POLICY IF EXISTS "makypay_service_update" ON makypay_transactions;
CREATE POLICY "makypay_service_insert" ON makypay_transactions
  FOR INSERT WITH CHECK (auth.role() = 'service_role');
CREATE POLICY "makypay_service_update" ON makypay_transactions
  FOR UPDATE USING (auth.role() = 'service_role');

DROP POLICY IF EXISTS "plans_service_write" ON plans;
CREATE POLICY "plans_service_write" ON plans
  FOR ALL USING (auth.role() = 'service_role') WITH CHECK (auth.role() = 'service_role');

DROP POLICY IF EXISTS "subscriptions_insert_service" ON subscriptions;
CREATE POLICY "subscriptions_insert_service" ON subscriptions
  FOR INSERT WITH CHECK (auth.role() = 'service_role');

-- ---------------------------------------------------------------------
-- 2. Protect billing columns on profiles
-- ---------------------------------------------------------------------
-- SECURITY INVOKER on purpose: current_user is then the caller's role
-- ('anon' / 'authenticated' for browser requests, 'service_role' for API
-- routes and webhooks, 'postgres' for the SQL editor).
CREATE OR REPLACE FUNCTION public.protect_profile_billing_columns()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  -- Server-side roles (API routes, webhooks, SQL editor) may change anything.
  IF current_user NOT IN ('anon', 'authenticated') THEN
    RETURN NEW;
  END IF;

  -- Admin panel users manage subscriptions from the dashboard.
  IF EXISTS (SELECT 1 FROM public.admins WHERE user_id = auth.uid()) THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.subscription := NULL;
    NEW.subscription_start_date := NULL;
    NEW.subscription_expiry_date := NULL;
    RETURN NEW;
  END IF;

  IF NEW.subscription IS DISTINCT FROM OLD.subscription
     OR NEW.subscription_start_date IS DISTINCT FROM OLD.subscription_start_date
     OR NEW.subscription_expiry_date IS DISTINCT FROM OLD.subscription_expiry_date THEN
    RAISE EXCEPTION 'Subscription fields can only be changed by the payment system'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profile_billing_columns ON profiles;
CREATE TRIGGER trg_protect_profile_billing_columns
  BEFORE INSERT OR UPDATE ON profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_billing_columns();

-- ---------------------------------------------------------------------
-- 3. Transactions: plan link + idempotent activation
-- ---------------------------------------------------------------------
ALTER TABLE makypay_transactions ADD COLUMN IF NOT EXISTS plan_id UUID REFERENCES plans(id);
ALTER TABLE makypay_transactions ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;
ALTER TABLE plans ADD COLUMN IF NOT EXISTS duration_in_hours INTEGER DEFAULT 0;

-- Transactions that were already completed before this migration have been
-- activated by the old code; mark them so they can never be activated again.
UPDATE makypay_transactions
   SET activated_at = COALESCE(updated_at, NOW())
 WHERE status = 'completed' AND activated_at IS NULL;

/**
 * Activate the subscription paid for by one MakyPay transaction.
 *
 * Call ONLY after the payment was confirmed as completed with the MakyPay
 * API (lib/subscription-activation.ts does this). Safe to call many times
 * and concurrently: the transaction row is locked and activated_at makes
 * the second caller a no-op.
 *
 *  - plan comes from the server-recorded plan_id (or, for older rows,
 *    the "Subscription: <plan>" description), never from the browser
 *  - the paid amount must cover the plan price
 *  - duration: hours > days > months (x30 days) > 30 days default
 *  - renewing early ADDS to the remaining time instead of replacing it
 */
CREATE OR REPLACE FUNCTION public.activate_makypay_transaction(
  p_uuid TEXT,
  p_paid_amount NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
  tx          makypay_transactions%ROWTYPE;
  pl          plans%ROWTYPE;
  cur_expiry  TIMESTAMPTZ;
  cur_start   TIMESTAMPTZ;
  dur         INTERVAL;
  new_expiry  TIMESTAMPTZ;
  plan_name   TEXT;
BEGIN
  SELECT * INTO tx FROM makypay_transactions WHERE uuid = p_uuid FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_found');
  END IF;

  IF tx.activated_at IS NOT NULL THEN
    RETURN jsonb_build_object('status', 'already_activated', 'user_id', tx.user_id);
  END IF;

  IF tx.plan_id IS NOT NULL THEN
    SELECT * INTO pl FROM plans WHERE id = tx.plan_id;
  ELSE
    SELECT * INTO pl FROM plans
     WHERE lower(trim(name)) = lower(trim(regexp_replace(COALESCE(tx.description, ''), '^Subscription:\s*', '', 'i')))
     LIMIT 1;
  END IF;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'plan_not_found', 'user_id', tx.user_id);
  END IF;

  IF COALESCE(pl.amount, 0) > 0 AND COALESCE(p_paid_amount, tx.amount, 0) < pl.amount THEN
    RETURN jsonb_build_object('status', 'amount_mismatch', 'user_id', tx.user_id,
                              'paid', COALESCE(p_paid_amount, tx.amount), 'required', pl.amount);
  END IF;

  dur := CASE
    WHEN COALESCE(pl.duration_in_hours, 0)  > 0 THEN make_interval(hours => pl.duration_in_hours)
    WHEN COALESCE(pl.duration_in_days, 0)   > 0 THEN make_interval(days  => pl.duration_in_days)
    WHEN COALESCE(pl.duration_in_months, 0) > 0 THEN make_interval(days  => pl.duration_in_months * 30)
    ELSE INTERVAL '30 days'
  END;

  plan_name := lower(trim(pl.name));

  INSERT INTO profiles (id) VALUES (tx.user_id) ON CONFLICT (id) DO NOTHING;
  SELECT subscription_expiry_date, subscription_start_date
    INTO cur_expiry, cur_start
    FROM profiles WHERE id = tx.user_id FOR UPDATE;

  new_expiry := GREATEST(NOW(), COALESCE(cur_expiry, NOW())) + dur;

  UPDATE profiles
     SET subscription             = plan_name,
         subscription_start_date  = CASE WHEN cur_expiry > NOW() THEN COALESCE(cur_start, NOW()) ELSE NOW() END,
         subscription_expiry_date = new_expiry
   WHERE id = tx.user_id;

  UPDATE makypay_transactions
     SET status = 'completed', activated_at = NOW(), updated_at = NOW()
   WHERE id = tx.id;

  INSERT INTO subscriptions (user_id, plan, payment_method, subscribed_at)
  VALUES (tx.user_id, plan_name, 'makypay', NOW());

  RETURN jsonb_build_object('status', 'activated', 'user_id', tx.user_id,
                            'plan', plan_name, 'expires_at', new_expiry);
END;
$$;

-- Only the server (service role) may run this — never the browser.
REVOKE ALL ON FUNCTION public.activate_makypay_transaction(TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.activate_makypay_transaction(TEXT, NUMERIC) TO service_role;
