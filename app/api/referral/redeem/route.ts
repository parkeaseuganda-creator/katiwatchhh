import { NextRequest, NextResponse } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase-admin';
import { getRequestUser } from '@/lib/server-auth';
import { canonicalContentKey, type FreeWatchType } from '@/lib/referral-config';

/**
 * POST /api/referral/redeem  { type: 'movie' | 'episode', id }
 * Auth: Authorization: Bearer <supabase access token>
 *
 * Spends one free-watch credit to unlock a movie or an episode for this user
 * (permanently). Unlocking something already unlocked is free.
 *   movie id   -> "<movieId>"
 *   episode id -> "<seriesId>:season:<n>:episode:<m>"
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => ({}));

  const user = await getRequestUser(request, body);
  if (!user) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 });
  }

  const type = body?.type as FreeWatchType;
  if (type !== 'movie' && type !== 'episode') {
    return NextResponse.json({ error: 'type must be "movie" or "episode"' }, { status: 400 });
  }

  const key = canonicalContentKey(type, body?.id);
  if (!key) {
    return NextResponse.json({ error: 'Invalid content id' }, { status: 400 });
  }

  if (!supabaseAdmin) {
    return NextResponse.json({ error: 'Service temporarily unavailable' }, { status: 503 });
  }

  const { data, error } = await supabaseAdmin.rpc('redeem_free_unlock', {
    p_user: user.id,
    p_content_type: type,
    p_content_key: key,
  });

  if (error || !data) {
    console.error('redeem_free_unlock failed:', error);
    return NextResponse.json({ error: 'Could not use free watch. Please try again.' }, { status: 500 });
  }

  const balance = {
    movieCredits: data.movie_credits ?? 0,
    episodeCredits: data.episode_credits ?? 0,
  };

  if (data.status === 'no_credits') {
    return NextResponse.json(
      { success: false, status: 'no_credits', error: 'You have no free watches left. Share KatiWatch to earn more!', ...balance },
      { status: 402 }
    );
  }

  return NextResponse.json({ success: true, status: data.status, ...balance });
}
