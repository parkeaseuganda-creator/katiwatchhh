import { describe, it, expect } from 'vitest';
import { signedLinkExpiry, isSignedLinkUsable } from '@/lib/signed-link';

const b64url = (obj: object) =>
  Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const proxyLink = (expSeconds: number) =>
  `https://api.reelplexi.com/v1/stream/proxy?token=${b64url({ alg: 'HS256' })}.${b64url({ exp: expSeconds })}.sig`;

describe('signed link expiry', () => {
  const now = Date.UTC(2026, 11, 4, 12, 0, 0);

  it('reads the JWT exp of a Reelplexi proxy link', () => {
    expect(signedLinkExpiry(proxyLink(now / 1000 + 600))).toBe(now + 600_000);
  });

  it('reads X-Amz-Date + X-Amz-Expires of a Wasabi download link', () => {
    const url = 'https://s3.eu-west-1.wasabisys.com/b/f.mkv?X-Amz-Date=20261204T120000Z&X-Amz-Expires=3600&X-Amz-Signature=x';
    expect(signedLinkExpiry(url)).toBe(now + 3_600_000);
  });

  it('returns null for links that state no expiry', () => {
    expect(signedLinkExpiry('https://cdn.example.com/movie.mp4')).toBeNull();
    expect(signedLinkExpiry('https://x.test/p?token=not-a-jwt')).toBeNull();
  });

  it('treats a link as unusable within 2 minutes of expiry', () => {
    expect(isSignedLinkUsable(proxyLink(now / 1000 + 600), 0, { now })).toBe(true);
    expect(isSignedLinkUsable(proxyLink(now / 1000 + 60), 0, { now })).toBe(false);
    expect(isSignedLinkUsable(proxyLink(now / 1000 - 1), 0, { now })).toBe(false);
  });

  it('falls back to the fetch time when the link states no expiry', () => {
    expect(isSignedLinkUsable('https://cdn.example.com/a.mp4', now - 5 * 60_000, { now })).toBe(true);
    expect(isSignedLinkUsable('https://cdn.example.com/a.mp4', now - 11 * 60_000, { now })).toBe(false);
  });
});
