/**
 * Referral program, subscription activation & paywall — Unit Tests
 *
 * Covers:
 * - Content keys / referral codes (lib/referral-config)
 * - activateMakyPayTransaction never activates without upstream confirmation
 * - Public Reelplexi proxy refuses stream/download paths
 * - Webhook / initiate no longer trust client-supplied payment data
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import {
  canonicalContentKey,
  episodeKey,
  normalizeReferralCode,
  parseEpisodeKey,
  withReferralCode,
} from '@/lib/referral-config';

// ─── referral-config ────────────────────────────────────────────────────────

describe('referral-config', () => {
  it('normalizes valid codes and rejects junk', () => {
    expect(normalizeReferralCode(' ab12cd34 ')).toBe('AB12CD34');
    expect(normalizeReferralCode('x')).toBeNull();
    expect(normalizeReferralCode('AB12CD34;drop')).toBeNull();
    expect(normalizeReferralCode(undefined)).toBeNull();
  });

  it('builds and parses episode keys symmetrically', () => {
    const key = episodeKey('series-1', 2, 7);
    expect(key).toBe('series-1:season:2:episode:7');
    expect(parseEpisodeKey(key)).toEqual({ seriesId: 'series-1', season: 2, episode: 7 });
    expect(parseEpisodeKey('series-1:2:7')).toBeNull();
  });

  it('canonicalises content keys and rejects malformed ids', () => {
    expect(canonicalContentKey('movie', 'abc-123')).toBe('abc-123');
    expect(canonicalContentKey('movie', 'abc 123')).toBeNull();
    expect(canonicalContentKey('episode', 's1:season:01:episode:3')).toBe('s1:season:1:episode:3');
    expect(canonicalContentKey('episode', 'nope')).toBeNull();
    expect(canonicalContentKey('movie', 42)).toBeNull();
  });

  it('adds or replaces ?ref= on share URLs', () => {
    expect(withReferralCode('https://www.katiwatch.com/movies/9', 'AB12CD34'))
      .toBe('https://www.katiwatch.com/movies/9?ref=AB12CD34');
    expect(withReferralCode('https://www.katiwatch.com/?ref=OLDCODE1&x=1', 'AB12CD34'))
      .toBe('https://www.katiwatch.com/?ref=AB12CD34&x=1');
    expect(withReferralCode('https://www.katiwatch.com/', null)).toBe('https://www.katiwatch.com/');
  });
});

// ─── activateMakyPayTransaction ─────────────────────────────────────────────

const rpc = vi.fn();
const checkTransactionStatus = vi.fn();

vi.mock('@/lib/supabase-admin', () => ({ supabaseAdmin: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock('@/lib/makypay', () => ({
  MakyPayService: { checkTransactionStatus: (...a: unknown[]) => checkTransactionStatus(...a) },
}));

describe('activateMakyPayTransaction', () => {
  beforeEach(() => {
    rpc.mockReset();
    checkTransactionStatus.mockReset();
  });

  it('rejects ids that could smuggle filter syntax', async () => {
    const { activateMakyPayTransaction } = await import('@/lib/subscription-activation');
    const r = await activateMakyPayTransaction('x,user_id.not.is.null');
    expect(r.status).toBe('invalid_id');
    expect(checkTransactionStatus).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });

  it('does NOT activate when MakyPay does not report the payment completed', async () => {
    checkTransactionStatus.mockResolvedValue({ isCompleted: false, status: 'processing', amount: 0 });
    const { activateMakyPayTransaction } = await import('@/lib/subscription-activation');
    const r = await activateMakyPayTransaction('11111111-2222-3333-4444-555555555555');
    expect(r.status).toBe('not_completed');
    expect(rpc).not.toHaveBeenCalled();
  });

  it('activates through the atomic SQL function with the upstream amount', async () => {
    checkTransactionStatus.mockResolvedValue({ isCompleted: true, status: 'completed', amount: 15000 });
    rpc.mockResolvedValue({ data: { status: 'activated', user_id: 'u1', plan: 'monthly', expires_at: 'x' }, error: null });
    const { activateMakyPayTransaction } = await import('@/lib/subscription-activation');
    const r = await activateMakyPayTransaction('11111111-2222-3333-4444-555555555555');
    expect(r.status).toBe('activated');
    expect(rpc).toHaveBeenCalledWith('activate_makypay_transaction', {
      p_uuid: '11111111-2222-3333-4444-555555555555',
      p_paid_amount: 15000,
    });
  });

  it('is idempotent: a second call reports already_activated', async () => {
    checkTransactionStatus.mockResolvedValue({ isCompleted: true, status: 'completed', amount: 15000 });
    rpc.mockResolvedValue({ data: { status: 'already_activated', user_id: 'u1' }, error: null });
    const { activateMakyPayTransaction } = await import('@/lib/subscription-activation');
    const r = await activateMakyPayTransaction('11111111-2222-3333-4444-555555555555');
    expect(r.status).toBe('already_activated');
  });
});

// ─── Public Reelplexi proxy ─────────────────────────────────────────────────

describe('Reelplexi proxy paywall', () => {
  const call = async (segments: string[]) => {
    const { GET } = await import('@/app/api/reelplexi/[...path]/route');
    const { NextRequest } = await import('next/server');
    const req = new NextRequest(`http://localhost/api/reelplexi/${segments.join('/')}`);
    return GET(req, { params: Promise.resolve({ path: segments }) });
  };

  it.each([
    [['v1', 'movies', 'abc', 'stream']],
    [['v1', 'series', 's1', 'seasons', '1', 'episodes', '2', 'stream']],
    [['v1', 'download', 'movie', 'abc']],
    [['v1', 'MOVIES', 'abc', 'Stream']],
  ])('refuses %j with 403', async (segments) => {
    const res = await call(segments);
    expect(res.status).toBe(403);
  });
});

// ─── Payment routes no longer trust the browser ─────────────────────────────

describe('Payment route hardening', () => {
  const read = (p: string) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf-8');

  it('initiate prices the plan from the database, not the request body', () => {
    const content = read('app/api/makypay/initiate/route.ts');
    expect(content).toContain(".from('plans')");
    expect(content).toContain('getRequestUser');
    expect(content).not.toContain('parseFloat(amount)');
  });

  it('webhook never writes the payload status or builds .or() filters from it', () => {
    const content = read('app/api/makypay/webhook/route.ts');
    expect(content).not.toContain('.or(');
    expect(content).not.toMatch(/status:\s*transaction\.status/);
    expect(content).toContain('activateMakyPayTransaction');
  });

  it('migration protects billing columns and revokes activation from browsers', () => {
    const sql = read('supabase/migrations/20261203000000_payment_hardening.sql');
    expect(sql).toContain('protect_profile_billing_columns');
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.activate_makypay_transaction\(TEXT, NUMERIC\) FROM PUBLIC, anon, authenticated/);
  });
});
