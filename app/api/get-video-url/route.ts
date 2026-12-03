import { NextRequest, NextResponse } from 'next/server';
import * as Reelplexi from '@/lib/reelplexi';
import { getSubscriptionAccess } from '@/lib/subscription-access';
import { getRequestUser } from '@/lib/server-auth';
import { episodeKey, parseEpisodeKey } from '@/lib/referral-config';
import { getFreeWatchBalance, hasFreeUnlock } from '@/lib/referral-server';

/**
 * Secure Video URL Endpoint using Reelplexi
 *
 * GET /api/get-video-url?type=movie&id=<movieId>
 * GET /api/get-video-url?type=episode&id=<seriesId>:season:<n>:episode:<m>
 * Auth: Authorization: Bearer <supabase access token>
 *
 * Returns the video URL ONLY after verifying:
 * 1. User is authenticated (valid Supabase session)
 * 2. For premium content: an active subscription OR a free-watch unlock
 *    earned through the referral program.
 *
 * 403 responses include the user's free-watch balance so the player can
 * offer "Use a free watch" instead of just "Subscribe".
 */
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = request.nextUrl;
    const contentId = searchParams.get('id');
    const contentType = searchParams.get('type'); // 'movie' or 'episode'

    if (!contentId || !contentType) {
      return NextResponse.json(
        { error: 'Missing id or type parameter' },
        { status: 400 }
      );
    }

    if (contentType !== 'movie' && contentType !== 'episode') {
      return NextResponse.json(
        { error: 'Type must be "movie" or "episode"' },
        { status: 400 }
      );
    }

    // --- Auth validation ---
    const user = await getRequestUser(request);
    if (!user) {
      return NextResponse.json(
        { error: 'Authentication required' },
        { status: 401 }
      );
    }

    // --- Content metadata (premium flag) ---
    let isPremiumContent = false;
    let trailerUrl: string | null = null;
    let fallbackVideoUrl: string | null = null;
    let unlockKey: string;
    let episodeRef: { seriesId: string; season: number; episode: number } | null = null;

    if (contentType === 'movie') {
      const movie = await Reelplexi.getReelplexiMovieById(contentId);
      if (!movie) {
        return NextResponse.json({ error: 'Content not found' }, { status: 404 });
      }
      isPremiumContent = !!movie.premium;
      trailerUrl = movie.trailer_url || null;
      fallbackVideoUrl = movie.video_url || null;
      unlockKey = contentId;
    } else {
      episodeRef = parseEpisodeKey(contentId);
      if (!episodeRef) {
        return NextResponse.json({ error: 'Invalid episode ID format' }, { status: 400 });
      }
      const episodes = await Reelplexi.getReelplexiEpisodes(episodeRef.seriesId, episodeRef.season);
      const episode = episodes.find((ep: any) => ep.episode_number === episodeRef!.episode);
      if (!episode) {
        return NextResponse.json({ error: 'Episode not found' }, { status: 404 });
      }
      isPremiumContent = !!episode.premium;
      fallbackVideoUrl = episode.video_url || null;
      unlockKey = episodeKey(episodeRef.seriesId, episodeRef.season, episodeRef.episode);
    }

    // --- Premium access check (BEFORE we ever fetch a stream URL) ---
    let accessVia: 'free_content' | 'subscription' | 'free_watch' = 'free_content';

    if (isPremiumContent) {
      if ((await getSubscriptionAccess(user.id)).active) {
        accessVia = 'subscription';
      } else if (await hasFreeUnlock(user.id, contentType, unlockKey)) {
        accessVia = 'free_watch';
      } else {
        const freeWatch = await getFreeWatchBalance(user.id);
        return NextResponse.json(
          {
            error: 'Premium subscription required',
            requirePremium: true,
            freeWatch,
            unlock: { type: contentType, id: unlockKey },
          },
          { status: 403 }
        );
      }
    }

    // --- Stream URL ---
    let streamUrl: string | null = null;
    if (contentType === 'movie') {
      const streamData = await Reelplexi.getReelplexiMovieStream(contentId);
      streamUrl = streamData?.stream_url || fallbackVideoUrl;
    } else if (episodeRef) {
      const streamData = await Reelplexi.getReelplexiEpisodeStream(episodeRef.seriesId, episodeRef.season, episodeRef.episode);
      streamUrl = streamData?.stream_url || fallbackVideoUrl;
    }

    if (!streamUrl) {
      return NextResponse.json(
        { error: 'No video available for this content' },
        { status: 404 }
      );
    }

    return NextResponse.json(
      {
        streamUrl,
        trailerUrl,
        isPremium: isPremiumContent,
        accessVia,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );

  } catch (error) {
    console.error('get-video-url: Internal error:', error);
    return NextResponse.json(
      { error: 'Internal server error' },
      { status: 500 }
    );
  }
}
