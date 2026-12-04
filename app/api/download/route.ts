import { NextRequest, NextResponse } from 'next/server';
import {
  getReelplexiMovieDownloadUrl,
  getReelplexiEpisodeDownloadUrl,
} from '@/lib/reelplexi';
import { getRequestUser } from '@/lib/server-auth';
import { getSubscriptionAccess } from '@/lib/subscription-access';

/**
 * GET /api/download?type=movie&id=<movieId>
 * GET /api/download?type=episode&id=<seriesId>&season=<n>&episode=<m>
 * GET /api/download?...&check=1  -> { allowed: true } (plan check only, no link)
 * Auth: Authorization: Bearer <supabase access token>
 *
 * Returns { url }: a presigned Wasabi URL (signed by Reelplexi with
 * response-content-disposition=attachment, so opening it downloads the file).
 *
 * Only signed-in users with an active subscription whose plan allows
 * downloads get a URL. The browser fetches it first and then opens it, so
 * there is no open redirect and no unauthenticated link to share around.
 *
 * The link is signed by Reelplexi and expires, so it is fetched fresh (never
 * cached) and the browser asks for it at the moment the user clicks Download.
 */
export async function GET(req: NextRequest) {
  const user = await getRequestUser(req);
  if (!user) {
    return NextResponse.json({ error: 'Please sign in to download.' }, { status: 401 });
  }

  const access = await getSubscriptionAccess(user.id, true);
  if (!access.allowDownloads) {
    return NextResponse.json(
      {
        error: access.active
          ? 'Your plan does not include downloads. Upgrade to download.'
          : 'Downloads need an active subscription.',
        requireDownloadPlan: true,
      },
      { status: 403 }
    );
  }

  const params = req.nextUrl.searchParams;
  const id = params.get('id');
  const type = params.get('type') || 'movie';

  if (!id || !/^[A-Za-z0-9_-]{1,100}$/.test(id)) {
    return NextResponse.json({ error: 'A valid id is required' }, { status: 400 });
  }

  if (params.get('check') === '1') {
    return NextResponse.json({ allowed: true }, { headers: { 'Cache-Control': 'private, no-store' } });
  }

  try {
    let url: string | null = null;

    if (type === 'movie') {
      url = await getReelplexiMovieDownloadUrl(id);
    } else if (type === 'episode') {
      const season = Number.parseInt(params.get('season') || '', 10);
      const episode = Number.parseInt(params.get('episode') || '', 10);
      if (!Number.isFinite(season) || !Number.isFinite(episode)) {
        return NextResponse.json({ error: 'season and episode are required' }, { status: 400 });
      }
      url = await getReelplexiEpisodeDownloadUrl(id, season, episode);
    } else {
      return NextResponse.json({ error: 'type must be "movie" or "episode"' }, { status: 400 });
    }

    if (!url) {
      return NextResponse.json({ error: 'This title is not available for download yet.' }, { status: 404 });
    }

    return NextResponse.json({ url }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    const upstreamStatus = (error as { status?: number })?.status;
    console.error('[Download API] Reelplexi lookup error:', { type, id, upstreamStatus, error });
    if (upstreamStatus === 404) {
      return NextResponse.json({ error: 'This title is not available for download yet.' }, { status: 404 });
    }
    if (upstreamStatus === 429) {
      // Reelplexi: 429 RATE_LIMIT_EXCEEDED = the monthly request limit is used up.
      console.error('CRITICAL: Reelplexi monthly request limit reached; downloads and streams are failing');
      return NextResponse.json({ error: 'Downloads are temporarily unavailable. Please try again later.' }, { status: 503 });
    }
    if (upstreamStatus === 401 || upstreamStatus === 403) {
      // 401 = invalid API key; 403 = Reelplexi plan lacks downloads, or the
      // key's Allowed IPs restriction rejected our server.
      console.error(`CRITICAL: Reelplexi refused the download request (HTTP ${upstreamStatus}); check REELPLEXI_API_KEY, plan and key restrictions`);
    }
    return NextResponse.json({ error: 'Could not prepare the download. Please try again.' }, { status: 502 });
  }
}
