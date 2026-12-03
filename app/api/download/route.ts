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
 * Auth: Authorization: Bearer <supabase access token>
 *
 * Returns { url }: a presigned Wasabi URL (signed by Reelplexi with
 * response-content-disposition=attachment, so opening it downloads the file).
 *
 * Only signed-in users with an active subscription whose plan allows
 * downloads get a URL. The browser fetches it first and then opens it, so
 * there is no open redirect and no unauthenticated link to share around.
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
      return NextResponse.json({ error: 'Download not available for this title' }, { status: 404 });
    }

    return NextResponse.json({ url }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('[Download API] Reelplexi lookup error:', error);
    return NextResponse.json({ error: 'Could not prepare the download. Please try again.' }, { status: 500 });
  }
}
