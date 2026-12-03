import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getRequestUser } from '@/lib/server-auth';
import { ensureReferralAccount, visitorHash } from '@/lib/referral-server';
import { REFERRAL_DAILY_CAP, REFERRAL_REWARD } from '@/lib/referral-config';

/**
 * GET /api/referral — the signed-in user's referral code and free-watch balance.
 * Auth: Authorization: Bearer <supabase access token>
 */
export async function GET(request: NextRequest) {
  const user = await getRequestUser(request);
  if (!user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }

  const account = await ensureReferralAccount(user.id);
  if (!account) {
    return NextResponse.json({ error: 'Referral program is temporarily unavailable' }, { status: 503 });
  }

  // Remember this browser as the sharer's own, so opening their own link
  // (even logged out) never earns credits.
  if (supabaseAdmin) {
    await supabaseAdmin.rpc('register_referrer_device', {
      p_user: user.id,
      p_visitor_hash: visitorHash(request),
    });
  }

  return NextResponse.json(
    {
      ...account,
      reward: REFERRAL_REWARD,
      dailyCap: REFERRAL_DAILY_CAP,
    },
    { headers: { 'Cache-Control': 'private, no-store' } }
  );
}
