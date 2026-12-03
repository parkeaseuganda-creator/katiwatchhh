import { supabaseAdmin } from './supabase-admin';

/**
 * Server-side view of what a user's subscription allows. The only source of
 * truth for paywalled actions (streaming premium content, downloads); the
 * browser-side `isPremium` flag is for display only.
 */
export interface SubscriptionAccess {
  active: boolean;
  plan: string | null;
  allowDownloads: boolean;
}

const NONE: SubscriptionAccess = { active: false, plan: null, allowDownloads: false };

/**
 * @param checkDownloads also look up whether the plan allows downloads
 *   (an extra query; streaming doesn't need it).
 */
export async function getSubscriptionAccess(userId: string, checkDownloads = false): Promise<SubscriptionAccess> {
  if (!supabaseAdmin) return NONE;

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('subscription, subscription_expiry_date')
    .eq('id', userId)
    .maybeSingle();

  const plan = profile?.subscription?.trim().toLowerCase() || null;
  const expiry = profile?.subscription_expiry_date;
  const notExpired = !!expiry &&
    new Date(typeof expiry === 'string' ? expiry.replace(/ /g, 'T') : expiry) > new Date();

  if (!plan || plan === 'free' || !notExpired) return NONE;
  if (!checkDownloads) return { active: true, plan, allowDownloads: false };

  // Downloads depend on the plan's admin setting. If the plan can't be found
  // (renamed / deleted), an active paying subscriber keeps downloads.
  const { data: plans } = await supabaseAdmin.from('plans').select('name, allow_downloads');
  const matched = plans?.find((p) => p.name?.trim().toLowerCase() === plan);

  return {
    active: true,
    plan,
    allowDownloads: matched ? matched.allow_downloads === true : true,
  };
}
