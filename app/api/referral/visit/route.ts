import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getRequestUser } from '@/lib/server-auth';
import { visitorHash } from '@/lib/referral-server';
import { normalizeReferralCode, REFERRAL_DAILY_CAP, REFERRAL_REWARD } from '@/lib/referral-config';

/**
 * POST /api/referral/visit  { code }
 *
 * Called once when someone lands on KatiWatch through a ?ref= link. The
 * sharer earns credits if this is a new visitor for them and they are under
 * the daily cap. Auth is optional: when the visitor is signed in we also
 * block them from crediting themselves.
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));
  const code = normalizeReferralCode(body?.code);
  if (!code) {
    return NextResponse.json({ status: 'invalid_code' }, { status: 400 });
  }

  if (!supabaseAdmin) {
    return NextResponse.json({ status: 'unavailable' }, { status: 503 });
  }

  // Bots and link-preview crawlers (WhatsApp, Facebook, Telegram unfurlers)
  // do not run this script, but filter obvious ones defensively.
  const ua = request.headers.get('user-agent') || '';
  if (!ua || /bot|crawler|spider|preview|facebookexternalhit|whatsapp|telegram/i.test(ua)) {
    return NextResponse.json({ status: 'ignored' });
  }

  const visitor = await getRequestUser(request);

  const { data, error } = await supabaseAdmin.rpc('record_referral_visit', {
    p_code: code,
    p_visitor_hash: visitorHash(request),
    p_visitor_user: visitor?.id ?? null,
    p_daily_cap: REFERRAL_DAILY_CAP,
    p_movie_credits: REFERRAL_REWARD.movieCreditsPerShare,
    p_episode_credits: REFERRAL_REWARD.episodeCreditsPerShare,
  });

  if (error) {
    console.error('record_referral_visit failed:', error);
    return NextResponse.json({ status: 'error' }, { status: 500 });
  }

  // Same response shape for every outcome a visitor can't act on; the
  // status is informational only.
  return NextResponse.json({ status: data });
}
