/**
 * Security Tests — Streaming Server & Credential Protection
 *
 * Ensures:
 * - Streaming server credentials are NOT exposed in client-side code
 * - The /api/stream proxy validates inputs properly
 * - No hardcoded secrets leak to the browser bundle
 * - Video URLs are properly sanitized
 */
import { describe, it, expect } from 'vitest';
import { normalizeVideoUrl } from '@/lib/utils';
import fs from 'fs';
import path from 'path';

// ─── Video URL Normalization ────────────────────────────────────────────────

describe('normalizeVideoUrl', () => {
  it('prepends https:// to bare domains', () => {
    expect(normalizeVideoUrl('example.com/video.mp4')).toBe('https://example.com/video.mp4');
  });

  it('leaves https:// URLs unchanged', () => {
    expect(normalizeVideoUrl('https://cdn.example.com/video.mp4')).toBe('https://cdn.example.com/video.mp4');
  });

  it('leaves http:// URLs unchanged', () => {
    expect(normalizeVideoUrl('http://cdn.example.com/video.mp4')).toBe('http://cdn.example.com/video.mp4');
  });

  it('returns "#" as-is', () => {
    expect(normalizeVideoUrl('#')).toBe('#');
  });

  it('returns empty string as-is', () => {
    expect(normalizeVideoUrl('')).toBe('');
  });
});

// ─── Credential Exposure Prevention ─────────────────────────────────────────

describe('Credential Security', () => {
  const clientSideFiles = [
    'components/ArtPlayer.tsx',
    'components/VideoPlayer.tsx',
    'components/StreamitHoverCard.tsx',
    'components/NetflixCard.tsx',
    'app/movies/[id]/page.tsx',
    'app/series/[id]/page.tsx',
  ];

  it('client-side components must NOT have CADDY credentials', () => {
    const artPlayerPath = path.resolve(__dirname, '../components/ArtPlayer.tsx');
    if (fs.existsSync(artPlayerPath)) {
      const content = fs.readFileSync(artPlayerPath, 'utf-8');
      // Must use proxy, not direct credentials
      expect(content).not.toContain('NEXT_PUBLIC_CADDY_USERNAME');
      expect(content).not.toContain('NEXT_PUBLIC_CADDY_PASSWORD');
      expect(content).not.toContain('MatTh3pAR');
      // Should route through /api/stream proxy
      expect(content).toContain('/api/stream');
    }
  });

  it('stream API route should use server-side-only env vars when configured', () => {
    const streamRoutePath = path.resolve(__dirname, '../app/api/stream/route.ts');
    if (fs.existsSync(streamRoutePath)) {
      const content = fs.readFileSync(streamRoutePath, 'utf-8');
      // Must use server-only env vars, NOT NEXT_PUBLIC_
      expect(content).not.toContain('NEXT_PUBLIC_CADDY');
      expect(content).toContain('CADDY_USERNAME');
      expect(content).toContain('CADDY_PASSWORD');
      // Must NOT have hardcoded credentials
      expect(content).not.toContain('MatTh3pAR');
    }
  });

  it('stream API error responses must NOT leak upstream URLs', () => {
    const streamRoutePath = path.resolve(__dirname, '../app/api/stream/route.ts');
    if (fs.existsSync(streamRoutePath)) {
      const content = fs.readFileSync(streamRoutePath, 'utf-8');
      // Must NOT return the upstream URL in error responses
      expect(content).not.toMatch(/url:\s*videoUrl/);
      // Must NOT return internal error details
      expect(content).not.toContain('details:');
    }
  });

  it('no client-side files contain streaming server passwords', () => {
    for (const filePath of clientSideFiles) {
      const fullPath = path.resolve(__dirname, '..', filePath);
      if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath, 'utf-8');
        expect(content).not.toContain('MatTh3pAR');
        expect(content).not.toContain('NEXT_PUBLIC_CADDY');
      }
    }
  });

  it('no client-side files log URLs to console', () => {
    for (const filePath of clientSideFiles) {
      const fullPath = path.resolve(__dirname, '..', filePath);
      if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath, 'utf-8');
        // Should not log URLs that might contain credentials
        expect(content).not.toMatch(/console\.(log|error).*[Uu]rl.*:/);
      }
    }
  });

  it('.env file should NOT be tracked in .gitignore', () => {
    const gitignorePath = path.resolve(__dirname, '../.gitignore');
    if (fs.existsSync(gitignorePath)) {
      const gitignore = fs.readFileSync(gitignorePath, 'utf-8');
      expect(gitignore).toContain('.env');
    }
  });

  it('service role key should never appear in client-side files', () => {
    for (const filePath of clientSideFiles) {
      const fullPath = path.resolve(__dirname, '..', filePath);
      if (fs.existsSync(fullPath)) {
        const content = fs.readFileSync(fullPath, 'utf-8');
        expect(content).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
        expect(content).not.toContain('service_role');
      }
    }
  });
});

// ─── Stream API Input Validation ────────────────────────────────────────────

describe('Stream API Route Security', () => {
  it('stream route requires url parameter', () => {
    const streamRoutePath = path.resolve(__dirname, '../app/api/stream/route.ts');
    if (fs.existsSync(streamRoutePath)) {
      const content = fs.readFileSync(streamRoutePath, 'utf-8');
      // Must check for missing URL
      expect(content).toContain("'url'");
      expect(content).toContain('400');
    }
  });

  it('stream route sanitizes download filenames', () => {
    const streamRoutePath = path.resolve(__dirname, '../app/api/stream/route.ts');
    if (fs.existsSync(streamRoutePath)) {
      const content = fs.readFileSync(streamRoutePath, 'utf-8');
      // Must sanitize filenames to prevent path traversal
      expect(content).toMatch(/replace.*[^a-zA-Z0-9]/);
    }
  });
});

// ─── Video URL Protection (Phases 1-3) ──────────────────────────────────────

describe('Video URL Protection', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf-8');

  it.each([
    'lib/api.ts',
    'app/movies/[id]/page.tsx',
    'app/movies/[id]/MovieDetailsClient.tsx',
    'app/series/[id]/page.tsx',
    'app/series/[id]/SeriesDetailsPage.tsx',
    'app/player/PlayerContent.tsx',
  ])('%s never selects video URLs from Supabase', (file) => {
    const content = read(file);
    expect(content).not.toMatch(/\.select\([^)]*(video_url|videolink_url)/);
    expect(content).not.toMatch(/\.select\(\s*["'`]\*/);
  });

  it('browser stream requests go through /api/get-video-url', () => {
    expect(read('lib/api.ts')).toContain('/api/get-video-url');
  });

  it('get-video-url requires a verified user and enforces the paywall', () => {
    const content = read('app/api/get-video-url/route.ts');
    expect(content).toContain('getRequestUser(');
    expect(content).toContain('401');
    expect(content).toContain('getSubscriptionAccess(');
    expect(content).toContain('hasFreeUnlock(');
  });

  it('getRequestUser verifies Bearer tokens with Supabase', () => {
    const content = read('lib/server-auth.ts');
    expect(content).toContain('Bearer ');
    expect(content).toContain('auth.getUser(');
  });

  it('signed stream and download links are never served from the cache', () => {
    const content = read('lib/reelplexi.ts');
    const calls = content.match(/fetchReelplexi\(`\/v1\/(download\/|movies\/\$\{id\}\/stream|series\/[^`]*\/stream)[^\n]*/g) || [];
    expect(calls).toHaveLength(4);
    for (const call of calls) expect(call).toContain('{ fresh: true }');
  });

  it('English download links are never served from the cache', () => {
    const content = read('lib/reelplexi.ts');
    const calls = content.match(/fetchReelplexi\(`\/v1\/english-[^`]*\/downloads`[^\n]*/g) || [];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call).toContain('{ fresh: true }');
  });

  it('the Reelplexi API key is never read through a NEXT_PUBLIC_ literal (it would be bundled)', () => {
    expect(read('lib/reelplexi.ts')).not.toContain('process.env.NEXT_PUBLIC_REELPLEXI_API_KEY');
  });

  it('download links are fetched at click time, not held in a dialog', () => {
    expect(read('components/IOSDownloadModal.tsx')).not.toContain('downloadUrl');
    for (const page of ['app/movies/[id]/MovieDetailsClient.tsx', 'app/series/[id]/SeriesDetailsPage.tsx']) {
      const content = read(page);
      expect(content).toContain('checkDownloadAccess(');
      expect(content).toContain('openDownload(');
    }
  });

  it('download route requires a download plan and never redirects to a caller URL', () => {
    const content = read('app/api/download/route.ts');
    expect(content).toContain('getRequestUser(');
    expect(content).toContain('getSubscriptionAccess(user.id, true)');
    expect(content).not.toMatch(/searchParams\.get\(\s*['"]url['"]\s*\)/);
    expect(content).not.toContain('NextResponse.redirect');
  });

  it('rate-limit.ts must NOT have bypass/disable', () => {
    const protPath = path.resolve(__dirname, '../lib/rate-limit.ts');
    if (fs.existsSync(protPath)) {
      const content = fs.readFileSync(protPath, 'utf-8');
      // Must NOT have a disabled bypass
      expect(content).not.toContain('TEMPORARILY DISABLED');
      expect(content).not.toMatch(/return\s*\{\s*allowed:\s*true\s*\}\s*;[\s\S]*\/\*.*ORIGINAL/);
      // Must have active rate limiting
      expect(content).toContain('checkRateLimit');
    }
  });

  it('home page watchlist queries must NOT include video_url', () => {
    const homePath = path.resolve(__dirname, '../app/page.tsx');
    if (fs.existsSync(homePath)) {
      const content = fs.readFileSync(homePath, 'utf-8');
      // Watchlist queries should use safe columns
      expect(content).not.toMatch(/from\('movies'\)\.select\('\*,?\s*vjs/);
      expect(content).not.toMatch(/from\('series'\)\.select\('\*,?\s*vjs/);
    }
  });
});
