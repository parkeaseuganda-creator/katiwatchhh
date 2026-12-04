/**
 * Reelplexi hands out two kinds of time-limited links:
 * - proxy links (…/v1/stream/proxy?token=<JWT>): the JWT's `exp` claim says
 *   when it stops working; after that Reelplexi answers 401/410 "token_expired";
 * - Wasabi/S3 presigned links (X-Amz-Date + X-Amz-Expires): download links,
 *   valid for 1 hour.
 * Client-safe: only reads the URL, never verifies anything.
 */

function jwtExpiry(token: string): number | null {
  const payload = token.split('.')[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(payload.length / 4) * 4, '='));
    const exp = Number(JSON.parse(json).exp);
    return Number.isFinite(exp) ? exp * 1000 : null;
  } catch {
    return null;
  }
}

function s3Expiry(params: URLSearchParams): number | null {
  const date = params.get('X-Amz-Date');
  const seconds = Number(params.get('X-Amz-Expires'));
  const m = date?.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  if (!m || !Number.isFinite(seconds)) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]) + seconds * 1000;
}

/** When the link expires (ms since epoch), or null if the URL doesn't say. */
export function signedLinkExpiry(url: string): number | null {
  let params: URLSearchParams;
  try {
    params = new URL(url, 'https://placeholder.invalid').searchParams;
  } catch {
    return null;
  }
  const token = params.get('token');
  return (token && jwtExpiry(token)) || s3Expiry(params);
}

/**
 * Whether a link fetched at `fetchedAt` can still be opened. Links that
 * don't state an expiry are trusted for `fallbackMs` after fetching.
 */
export function isSignedLinkUsable(
  url: string,
  fetchedAt: number,
  { now = Date.now(), marginMs = 2 * 60_000, fallbackMs = 10 * 60_000 } = {}
): boolean {
  const expiry = signedLinkExpiry(url);
  if (expiry !== null) return expiry - marginMs > now;
  return now - fetchedAt < fallbackMs;
}
