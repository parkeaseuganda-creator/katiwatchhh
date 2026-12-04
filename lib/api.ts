import { Movie, Series, Genre } from './supabase'
import * as Reelplexi from './reelplexi'
import { episodeKey, type FreeWatchBalance, type FreeWatchType } from './referral-config'

// Movies API
export async function getMovies(limit = 20, page = 1, genre?: string) {
  try {
    const movies = await Reelplexi.getReelplexiMovies(page, limit, genre);
    return movies as Movie[];
  } catch (error) {
    console.error('Error fetching movies from Reelplexi:', error);
    return [];
  }
}

export async function getMovieById(id: string) {
  try {
    const movie = await Reelplexi.getReelplexiMovieById(id);
    return movie as Movie | null;
  } catch (error) {
    console.error(`Error fetching movie ${id}:`, error);
    return null;
  }
}

export async function getMovieTrailers(id: string) {
  try {
    return await Reelplexi.getReelplexiMovieTrailers(id);
  } catch (error) {
    console.error(`Error fetching movie trailers ${id}:`, error);
    return [];
  }
}

// ─── Secure streaming ──────────────────────────────────────────────────────
// In the browser, stream URLs come ONLY from /api/get-video-url, which checks
// the subscription / free-watch unlock on the server. (The public Reelplexi
// proxy refuses stream paths.)

export type StreamResult =
  | { ok: true; url: string; accessVia?: string }
  | {
      ok: false;
      reason: 'auth_required' | 'premium_required' | 'not_found' | 'error';
      freeWatch?: FreeWatchBalance;
      message?: string;
    };

async function browserAuthHeaders(): Promise<Record<string, string>> {
  const { supabase } = await import('./supabase');
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/**
 * Ask the server for a playable URL.
 *   movie:   requestStream('movie', movieId)
 *   episode: requestStream('episode', episodeKey(seriesId, season, episode))
 */
export async function requestStream(type: FreeWatchType, id: string): Promise<StreamResult> {
  try {
    const res = await fetch(
      `/api/get-video-url?type=${type}&id=${encodeURIComponent(id)}`,
      { headers: await browserAuthHeaders(), cache: 'no-store' }
    );
    const data = await res.json().catch(() => ({}));

    if (res.ok && data.streamUrl) return { ok: true, url: data.streamUrl, accessVia: data.accessVia };
    if (res.status === 401) return { ok: false, reason: 'auth_required' };
    if (res.status === 403 && data.requirePremium) {
      return { ok: false, reason: 'premium_required', freeWatch: data.freeWatch };
    }
    if (res.status === 404) return { ok: false, reason: 'not_found', message: data.error };
    return { ok: false, reason: 'error', message: data.error };
  } catch (error) {
    console.error('requestStream failed:', error);
    return { ok: false, reason: 'error' };
  }
}

export type RedeemResult =
  | { ok: true; balance: FreeWatchBalance }
  | { ok: false; reason: 'no_credits' | 'auth_required' | 'error'; balance?: FreeWatchBalance; message?: string };

/** Spend one free-watch credit on a movie / episode (free if already unlocked). */
export async function redeemFreeWatch(type: FreeWatchType, id: string): Promise<RedeemResult> {
  try {
    const res = await fetch('/api/referral/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await browserAuthHeaders()) },
      body: JSON.stringify({ type, id }),
    });
    const data = await res.json().catch(() => ({}));
    const balance = { movieCredits: data.movieCredits ?? 0, episodeCredits: data.episodeCredits ?? 0 };
    if (res.ok && data.success) return { ok: true, balance };
    if (res.status === 401) return { ok: false, reason: 'auth_required' };
    if (data.status === 'no_credits') return { ok: false, reason: 'no_credits', balance, message: data.error };
    return { ok: false, reason: 'error', message: data.error };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

export type DownloadTarget =
  | { type: 'movie'; id: string }
  | { type: 'episode'; id: string; season: number; episode: number };

export type DownloadResult =
  | { ok: true; url: string }
  | { ok: false; reason: 'auth_required' | 'upgrade_required' | 'error'; message?: string };

function downloadQuery(target: DownloadTarget, checkOnly: boolean): string {
  const qs = new URLSearchParams({ type: target.type, id: target.id });
  if (target.type === 'episode') {
    qs.set('season', String(target.season));
    qs.set('episode', String(target.episode));
  }
  if (checkOnly) qs.set('check', '1');
  return qs.toString();
}

async function callDownloadApi(target: DownloadTarget, checkOnly: boolean): Promise<DownloadResult> {
  try {
    const res = await fetch(`/api/download?${downloadQuery(target, checkOnly)}`, {
      headers: await browserAuthHeaders(),
      cache: 'no-store',
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && (checkOnly ? data.allowed : data.url)) return { ok: true, url: data.url ?? '' };
    if (res.status === 401) return { ok: false, reason: 'auth_required' };
    if (res.status === 403) return { ok: false, reason: 'upgrade_required', message: data.error };
    return { ok: false, reason: 'error', message: data.error };
  } catch {
    return { ok: false, reason: 'error' };
  }
}

/**
 * Check the user may download (signed in, plan with downloads) without
 * fetching a link. Use it before showing a download dialog.
 */
export function checkDownloadAccess(target: DownloadTarget): Promise<DownloadResult> {
  return callDownloadApi(target, true);
}

/**
 * Start a download from a click handler. The links Reelplexi signs expire,
 * so the link is fetched now, not when a dialog opened. The new tab is
 * opened synchronously, before any await, because mobile browsers block
 * window.open() after one; it is pointed at the link once it arrives.
 */
export async function openDownload(target: DownloadTarget): Promise<DownloadResult> {
  const tab = window.open('', '_blank');
  const result = await callDownloadApi(target, false);
  if (result.ok) {
    if (tab) tab.location.href = result.url;
    else window.location.href = result.url;
  } else {
    tab?.close();
  }
  return result;
}

function asStreamData(url: string) {
  return { stream_url: url, proxy_url: url, video_url: url };
}

export async function getMovieStream(id: string) {
  try {
    if (typeof window !== 'undefined') {
      const r = await requestStream('movie', id);
      return r.ok ? asStreamData(r.url) : null;
    }
    return await Reelplexi.getReelplexiMovieStream(id);
  } catch (error) {
    console.error(`Error fetching movie stream ${id}:`, error);
    return null;
  }
}

export async function getFeaturedMovie() {
  try {
    const movies = await Reelplexi.getReelplexiTrendingMovies(1, 1);
    return (movies[0] || null) as Movie | null;
  } catch (error) {
    console.error('Error fetching featured movie from Reelplexi:', error);
    return null;
  }
}

export async function getPopularMovies(limit = 6) {
  try {
    const movies = await Reelplexi.getReelplexiTrendingMovies(1, limit);
    return movies as Movie[];
  } catch (error) {
    console.error('Error fetching popular movies:', error);
    return [];
  }
}



export async function getSeries(limit = 24, page = 1, genre?: string) {
  try {
    const series = await Reelplexi.getReelplexiSeries(page, limit, genre);
    return series as Series[];
  } catch (error) {
    console.error('Error fetching series from Reelplexi:', error);
    return [];
  }
}



export async function getSeriesById(id: string) {
  try {
    const series = await Reelplexi.getReelplexiSeriesById(id);
    return series as Series | null;
  } catch (error) {
    console.error(`Error fetching series ${id}:`, error);
    return null;
  }
}

export async function getSeriesTrailers(id: string) {
  try {
    return await Reelplexi.getReelplexiSeriesTrailers(id);
  } catch (error) {
    console.error(`Error fetching series trailers ${id}:`, error);
    return [];
  }
}

export async function getEpisodes(seriesId: string, season: number) {
  try {
    return await Reelplexi.getReelplexiEpisodes(seriesId, season);
  } catch (error) {
    console.error(`Error fetching episodes for series ${seriesId} season ${season}:`, error);
    return [];
  }
}

export async function getEpisodeStream(seriesId: string, season: number, episode: number) {
  try {
    if (typeof window !== 'undefined') {
      const r = await requestStream('episode', episodeKey(seriesId, season, episode));
      return r.ok ? asStreamData(r.url) : null;
    }
    return await Reelplexi.getReelplexiEpisodeStream(seriesId, season, episode);
  } catch (error) {
    console.error(`Error fetching stream for series ${seriesId} season ${season} episode ${episode}:`, error);
    return null;
  }
}

// Translated in Streamit previously meant NO VJ_ID (original language)
export async function getTranslatedMovies(limit = 6) {
  try {
    // Fetch a larger batch to filter
    const movies = await Reelplexi.getReelplexiMovies(1, 50);
    return movies.filter((m: any) => !m.vj_id).slice(0, limit) as Movie[];
  } catch (error) {
    console.error('Error fetching translated movies:', error);
    return [];
  }
}

export async function getTranslatedSeries(limit = 6) {
  try {
    const series = await Reelplexi.getReelplexiSeries(1, 50);
    return series.filter((s: any) => !s.vj_id).slice(0, limit) as Series[];
  } catch (error) {
    console.error('Error fetching translated series:', error);
    return [];
  }
}

export async function getTranslatedContent(limit = 12) {
  const movies = await getTranslatedMovies(limit);
  const series = await getTranslatedSeries(limit);
  
  const combined = [];
  const maxLength = Math.max(movies.length, series.length);
  for (let i = 0; i < maxLength; i++) {
    if (movies[i]) combined.push(movies[i]);
    if (series[i]) combined.push(series[i]);
  }
  
  return combined.slice(0, limit);
}

export async function getVJMovies(limit = 6) {
  try {
    const movies = await Reelplexi.getReelplexiMovies(1, 50);
    return movies.filter((m: any) => !!m.vj_id).slice(0, limit) as (Movie & { vjs: { id: string; name: string } | null })[];
  } catch (error) {
    console.error('Error fetching VJ movies:', error);
    return [];
  }
}

export async function getVJSeries(limit = 6) {
  try {
    const series = await Reelplexi.getReelplexiSeries(1, 50);
    return series.filter((s: any) => !!s.vj_id).slice(0, limit) as (Series & { vjs: { id: string; name: string } | null })[];
  } catch (error) {
    console.error('Error fetching VJ series:', error);
    return [];
  }
}

export async function getVJContent(limit = 12) {
  const movies = await getVJMovies(limit);
  const series = await getVJSeries(limit);
  
  const combined = [];
  const maxLength = Math.max(movies.length, series.length);
  for (let i = 0; i < maxLength; i++) {
    if (movies[i]) combined.push(movies[i]);
    if (series[i]) combined.push(series[i]);
  }
  
  return combined.slice(0, limit);
}

// Genres API
let genreRowsCache: any[] | null = null;
let genreRowsCacheTime: number = 0;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export async function getGenres() {
  try {
    return await Reelplexi.getReelplexiGenres() as Genre[];
  } catch (error) {
    console.error('Error fetching genres from Reelplexi:', error);
    return [];
  }
}

export async function getGenreRowsForHome(limit = 12) {
  if (genreRowsCache && Date.now() - genreRowsCacheTime < CACHE_TTL && genreRowsCache.length > 0) {
    return genreRowsCache;
  }

  try {
    const genres = await getGenres();
    let genreRows: any[] = [];
    
    if (genres && genres.length > 0) {
      // Take top 3 genres and fetch in parallel for speed
      const topGenres = genres.slice(0, 3);
      
      const fetchedRows = await Promise.all(
        topGenres.map(async (genre) => {
          try {
            // Fetch movies and series in parallel
            const [movies, series] = await Promise.all([
              Reelplexi.getReelplexiMoviesByGenre(genre.id, 1, limit).catch(() => []),
              Reelplexi.getReelplexiSeriesByGenre(genre.id, 1, limit).catch(() => [])
            ]);
            return {
              name: genre.name,
              movies: movies || [],
              series: series || []
            };
          } catch (error) {
            console.error(`Error fetching content for genre ${genre.name}:`, error);
            return { name: genre.name, movies: [], series: [] };
          }
        })
      );
      
      // Only include genres that have content
      genreRows = fetchedRows.filter(row => row.movies.length > 0 || row.series.length > 0);
      
      // Return immediately if we have genre rows
      if (genreRows.length > 0) {
        genreRowsCache = genreRows;
        genreRowsCacheTime = Date.now();
        return genreRows;
      }
    }
    
    // Fallback: If API returned no genres, build them from recent content
    console.log('Using fallback genre row generation from recent content');
    
    // Fetch movies and series in parallel for speed
    const [allMovies, allSeries] = await Promise.all([
      getMovies(limit * 2),
      getSeries(limit * 2)
    ]);
    
    const allContent = [...allMovies, ...allSeries];
    
    const genreMap = new Map<string, any[]>();
    allContent.forEach(item => {
      if (item.genre_ids && Array.isArray(item.genre_ids)) {
        item.genre_ids.forEach((g: string) => {
          const prettyName = g.charAt(0).toUpperCase() + g.slice(1);
          if (!genreMap.has(prettyName)) genreMap.set(prettyName, []);
          if (!genreMap.get(prettyName)!.find(existing => existing.id === item.id)) {
            genreMap.get(prettyName)!.push(item);
          }
        });
      }
    });
    
    const extractedGenres = Array.from(genreMap.entries())
      .map(([name, content]) => ({
        name,
        movies: content.filter(item => item.type === 'movie'),
        series: content.filter(item => item.type === 'series')
      }))
      .sort((a, b) => (b.movies.length + b.series.length) - (a.movies.length + a.series.length))
      .slice(0, 3);
      
    genreRows = extractedGenres.filter(g => g.movies.length >= 2 || g.series.length >= 2);
    
    genreRowsCache = genreRows;
    genreRowsCacheTime = Date.now();
    return genreRows;
  } catch (error) {
    console.error('Error fetching genre rows for home:', error);
    return [];
  }
}

// Search API using Reelplexi API filters
const genreSearchCache = new Map<string, { data: any, timestamp: number }>();
const GENRE_CACHE_TTL = 5 * 60 * 1000;

export async function searchMovies(query: string, limit = 500, page = 1, vjName?: string, genre?: string, year?: string) {
  try {
    const q = query.trim();
    if (!q && !vjName && genre) {
      const cacheKey = `movies_genre_${genre}_p${page}_l${limit}`;
      const cached = genreSearchCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < GENRE_CACHE_TTL) {
        return cached.data as Movie[];
      }
      const movies = await Reelplexi.getReelplexiMoviesByGenre(genre, page, limit);
      genreSearchCache.set(cacheKey, { data: movies, timestamp: Date.now() });
      return movies as Movie[];
    }
    // Always use search endpoint to ensure genre filter works
    const movies = await Reelplexi.searchReelplexiMovies(q, page, limit, vjName, genre, year);
    return movies as Movie[];
  } catch (error) {
    console.error('Error searching movies:', error);
    return [];
  }
}

export async function searchSeries(query: string, limit = 500, page = 1, vjName?: string, genre?: string, year?: string) {
  try {
    const q = query.trim();
    if (!q && !vjName && genre) {
      const cacheKey = `series_genre_${genre}_p${page}_l${limit}`;
      const cached = genreSearchCache.get(cacheKey);
      if (cached && Date.now() - cached.timestamp < GENRE_CACHE_TTL) {
        return cached.data as Series[];
      }
      const series = await Reelplexi.getReelplexiSeriesByGenre(genre, page, limit);
      genreSearchCache.set(cacheKey, { data: series, timestamp: Date.now() });
      return series as Series[];
    }
    // Always use search endpoint to ensure genre filter works
    const series = await Reelplexi.searchReelplexiSeries(q, page, limit, vjName, genre, year);
    return series as Series[];
  } catch (error) {
    console.error('Error searching series:', error);
    return [];
  }
}

export async function searchAllContent(query: string, limit = 500, page = 1, vjName?: string, genre?: string) {
  try {
    if (!query.trim() && !vjName) {
      const [m, s] = await Promise.all([
        getMovies(limit, page, genre),
        getSeries(limit, page, genre)
      ]);
      const combined = [...m, ...s].sort((a: any, b: any) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime());
      return combined.slice(0, limit);
    }
    const q = query.trim();
    const items = await Reelplexi.searchReelplexiAll(q, page, limit, vjName, genre);
    return items as any[];
  } catch (error) {
    console.error('Error searching all content:', error);
    return [];
  }
}



export async function getVJs() {
  try {
    const vjs = await Reelplexi.getReelplexiVJs(1, 100);
    // VJ ids must be case-insensitive to match correctly on the frontend filters
    return vjs.map((vj: any) => ({ id: (vj.name || '').toLowerCase(), name: vj.name }));
  } catch (error) {
    console.error('Error fetching vjs:', error);
    return [];
  }
}

// Related content by genre
export async function getRelatedMoviesByGenre(movieId: string, genreIds: string[], limit = 6) {
  try {
    const movies = await Reelplexi.getReelplexiRelatedMoviesByGenre(movieId, 1, limit);
    if (movies && movies.length > 0) {
      return movies as Movie[];
    }
    
    // Fallback logic if API returns empty
    const allMovies = await getMovies(50, 1);
    const related = allMovies
      .filter(m => m.id !== movieId)
      .sort(() => Math.random() - 0.5)
      .slice(0, limit);
    return related;
  } catch (error) {
    console.error('Error fetching related movies:', error);
    return [];
  }
}

export async function getRelatedSeriesByGenre(seriesId: string, genreIds: string[], limit = 6) {
  try {
    const series = await Reelplexi.getReelplexiRelatedSeriesByGenre(seriesId, 1, limit);
    if (series && series.length > 0) {
      return series as Series[];
    }
    
    // Fallback logic if API returns empty
    const allSeries = await getSeries(50, 1);
    const related = allSeries
      .filter(s => s.id !== seriesId)
      .sort(() => Math.random() - 0.5)
      .slice(0, limit);
    return related;
  } catch (error) {
    console.error('Error fetching related series:', error);
    return [];
  }
}

// Kilax Exclusive Content API - Mapping to Trending for now since Reelplexi is the source
export async function getKilaxExclusiveMovies(limit = 6) {
  try {
    const movies = await Reelplexi.getReelplexiTrendingMovies(1, limit);
    return movies as Movie[];
  } catch (error) {
    console.error('Error fetching Kilax exclusive movies:', error);
    return [];
  }
}

export async function getKilaxExclusiveSeries(limit = 6) {
  try {
    const series = await Reelplexi.getReelplexiTrendingSeries(1, limit);
    return series as Series[];
  } catch (error) {
    console.error('Error fetching Kilax exclusive series:', error);
    return [];
  }
}

export async function getKilaxExclusiveContent(limit = 12) {
  try {
    const all = await Reelplexi.getReelplexiTrendingAll(1, limit);
    return all as Array<(Movie | Series) & { type: 'movie' | 'series'; vjs: { id: string; name: string } | null }>;
  } catch (error) {
    console.error('Error fetching Kilax exclusive content:', error);
    return [];
  }
}

// Category API
export async function getMoviesByCategory(category: string, limit = 20) {
  try {
    const movies = await Reelplexi.getReelplexiMoviesByGenre(category.toLowerCase(), 1, limit);
    return movies as Movie[];
  } catch (error) {
    console.error('Error fetching movies by category:', error);
    return [];
  }
}

export async function getSeriesByCategory(category: string, limit = 20) {
  try {
    const series = await Reelplexi.getReelplexiSeriesByGenre(category.toLowerCase(), 1, limit);
    return series as Series[];
  } catch (error) {
    console.error('Error fetching series by category:', error);
    return [];
  }
}

// Download API
export async function getMovieDownload(id: string) {
  return await Reelplexi.getReelplexiMovieDownloadUrl(id);
}

export async function getEpisodeDownload(seriesId: string, season: number, episode: number) {
  return await Reelplexi.getReelplexiEpisodeDownloadUrl(seriesId, season, episode);
}

// English Movies API
export async function getEnglishMovies(type: 'popular' | 'trending' | 'top-rated' | 'now-playing' | 'upcoming' = 'popular', limit = 20, page = 1) {
  try {
    return await Reelplexi.getReelplexiEnglishMovies(type, page, limit);
  } catch (error) {
    console.error('Error fetching English movies:', error);
    return [];
  }
}

export async function searchEnglishMovies(query: string, limit = 100, page = 1) {
  try {
    return await Reelplexi.searchReelplexiEnglishMovies(query, page, limit);
  } catch (error) {
    console.error('Error searching English movies:', error);
    return [];
  }
}

export async function getEnglishMovieDownloads(tmdbId: string) {
  try {
    return await Reelplexi.getReelplexiEnglishMovieDownloads(tmdbId);
  } catch (error) {
    console.error(`Error fetching English movie downloads for ${tmdbId}:`, error);
    return { title: '', downloads: [], subtitles: [] };
  }
}

// English Series API
export async function getEnglishSeries(type: 'popular' | 'trending' | 'top-rated' = 'popular', limit = 20, page = 1) {
  try {
    return await Reelplexi.getReelplexiEnglishSeries(type, page, limit);
  } catch (error) {
    console.error('Error fetching English series:', error);
    return [];
  }
}

export async function searchEnglishSeries(query: string, limit = 50, page = 1) {
  try {
    return await Reelplexi.searchReelplexiEnglishSeries(query, page, limit);
  } catch (error) {
    console.error('Error searching English series:', error);
    return [];
  }
}

export async function getEnglishSeriesDetails(tmdbId: string) {
  try {
    return await Reelplexi.getReelplexiEnglishSeriesDetails(tmdbId);
  } catch (error) {
    console.error(`Error fetching English series details for ${tmdbId}:`, error);
    return null;
  }
}

export async function getEnglishSeriesSeason(tmdbId: string, seasonNumber: number) {
  try {
    return await Reelplexi.getReelplexiEnglishSeriesSeason(tmdbId, seasonNumber);
  } catch (error) {
    console.error(`Error fetching season ${seasonNumber} for English series ${tmdbId}:`, error);
    return null;
  }
}

export async function getEnglishEpisodeDownloads(tmdbId: string, seasonNumber: number, episodeNumber: number) {
  try {
    return await Reelplexi.getReelplexiEnglishEpisodeDownloads(tmdbId, seasonNumber, episodeNumber);
  } catch (error) {
    console.error(`Error fetching episode downloads for English series ${tmdbId} S${seasonNumber}E${episodeNumber}:`, error);
    return { title: '', season_number: seasonNumber, episode_number: episodeNumber, downloads: [], subtitles: [] };
  }
}


// Sports & Live TV API
export async function getSportsChannels(page = 1, perPage = 50, category?: string) {
  try {
    return await Reelplexi.getReelplexiSportsChannels(page, perPage, category);
  } catch (error) {
    console.error('Error fetching sports channels:', error);
    return { total: 0, page: 1, per_page: perPage, categories: [], data: [] };
  }
}

export async function searchSportsChannels(query: string) {
  try {
    return await Reelplexi.searchReelplexiSportsChannels(query);
  } catch (error) {
    console.error('Error searching sports channels:', error);
    return [];
  }
}

export async function getLiveEvents() {
  try {
    return await Reelplexi.getReelplexiLiveEvents();
  } catch (error) {
    console.error('Error fetching live events:', error);
    return [];
  }
}

// Regions API
export async function getRegions() {
  try {
    return await Reelplexi.getReelplexiRegions();
  } catch (error) {
    console.error('Error fetching regions:', error);
    return [];
  }
}

export async function getRegionContent(regionSlug: string, page = 1, perPage = 20, genre?: string, year?: string) {
  try {
    return await Reelplexi.getReelplexiRegionContent(regionSlug, page, perPage, genre, year);
  } catch (error) {
    console.error(`Error fetching region content for ${regionSlug}:`, error);
    return { region: { slug: regionSlug, name: regionSlug }, data: [], pagination: { page, per_page: perPage, total: 0, total_pages: 0 } };
  }
}

export async function getRegionMovies(regionSlug: string, page = 1, perPage = 20, genre?: string, year?: string) {
  try {
    return await Reelplexi.getReelplexiRegionMovies(regionSlug, page, perPage, genre, year);
  } catch (error) {
    console.error(`Error fetching region movies for ${regionSlug}:`, error);
    return [];
  }
}

export async function getRegionSeries(regionSlug: string, page = 1, perPage = 20, genre?: string, year?: string) {
  try {
    return await Reelplexi.getReelplexiRegionSeries(regionSlug, page, perPage, genre, year);
  } catch (error) {
    console.error(`Error fetching region series for ${regionSlug}:`, error);
    return [];
  }
}