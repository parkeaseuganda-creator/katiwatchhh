/**
 * Referral ("Share & Watch Free") program settings.
 * Safe to import from both client and server code.
 *
 * How it works:
 *   - Every signed-in user gets a personal code. Anything they share from
 *     KatiWatch carries it as ?ref=CODE.
 *   - A share counts when a NEW person actually opens that link (a tap on
 *     "Share" alone cannot be verified, and would be trivial to farm).
 *   - Each counted share = 1 free movie + 2 free episodes (any series).
 *   - A free watch unlocks that one title for that user permanently.
 */
export const REFERRAL_REWARD = {
  movieCreditsPerShare: 1,
  episodeCreditsPerShare: 2,
} as const;

/** Max shares that earn credits per referrer in any rolling 24 hours. */
export const REFERRAL_DAILY_CAP = 5;

/** Query-string parameter carrying the referral code. */
export const REFERRAL_PARAM = 'ref';

const CODE_PATTERN = /^[A-Z0-9]{6,12}$/;

export function normalizeReferralCode(code: unknown): string | null {
  if (typeof code !== 'string') return null;
  const c = code.trim().toUpperCase();
  return CODE_PATTERN.test(c) ? c : null;
}

export type FreeWatchType = 'movie' | 'episode';

export interface FreeWatchBalance {
  movieCredits: number;
  episodeCredits: number;
}

/**
 * Canonical key for a piece of content, matching /api/get-video-url's ids:
 *   movie   -> "<movieId>"
 *   episode -> "<seriesId>:season:<n>:episode:<m>"
 */
export function episodeKey(seriesId: string, season: number, episode: number): string {
  return `${seriesId}:season:${season}:episode:${episode}`;
}

export function parseEpisodeKey(id: string): { seriesId: string; season: number; episode: number } | null {
  const parts = id.split(':');
  if (parts.length !== 5 || parts[1] !== 'season' || parts[3] !== 'episode') return null;
  const season = Number.parseInt(parts[2], 10);
  const episode = Number.parseInt(parts[4], 10);
  if (!parts[0] || !Number.isFinite(season) || !Number.isFinite(episode)) return null;
  return { seriesId: parts[0], season, episode };
}

/** Normalise a client-supplied content id into the canonical key (or null). */
export function canonicalContentKey(type: FreeWatchType, id: unknown): string | null {
  if (typeof id !== 'string' || id.length === 0 || id.length > 200) return null;
  if (type === 'movie') return /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
  const parsed = parseEpisodeKey(id);
  return parsed ? episodeKey(parsed.seriesId, parsed.season, parsed.episode) : null;
}

/** Add (or replace) the referral code on a URL. */
export function withReferralCode(url: string, code: string | null | undefined): string {
  if (!code) return url;
  try {
    const u = new URL(url);
    u.searchParams.set(REFERRAL_PARAM, code);
    return u.toString();
  } catch {
    return url;
  }
}
