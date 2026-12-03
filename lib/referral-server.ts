import { createHash } from 'crypto';
import type { NextRequest } from 'next/server';
import { supabaseAdmin } from './supabase-admin';
import type { FreeWatchBalance, FreeWatchType } from './referral-config';

/**
 * Server-only referral helpers. All writes go through the SQL functions in
 * supabase/migrations/20261203000001_referral_program.sql.
 */

/**
 * A privacy-preserving fingerprint of whoever made this request: a salted
 * SHA-256 of client IP + user agent. Raw IPs are never stored.
 *
 * Deliberately NOT based on anything the browser controls (cookies,
 * localStorage), so opening a link again in a private window from the same
 * phone does not count as a new person.
 */
export function visitorHash(request: NextRequest): string {
  const forwarded = request.headers.get('x-forwarded-for') || '';
  const ip = forwarded.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';
  const ua = request.headers.get('user-agent') || 'unknown';
  const salt = process.env.REFERRAL_HASH_SALT || process.env.SUPABASE_SERVICE_ROLE_KEY || 'katiwatch-referrals';
  return createHash('sha256').update(`${salt}|${ip}|${ua}`).digest('hex');
}

export interface ReferralAccount extends FreeWatchBalance {
  code: string;
  sharesCredited: number;
}

export async function ensureReferralAccount(userId: string): Promise<ReferralAccount | null> {
  if (!supabaseAdmin) return null;
  const { data, error } = await supabaseAdmin.rpc('ensure_referral_account', { p_user: userId });
  if (error || !data) {
    console.error('ensureReferralAccount failed:', error);
    return null;
  }
  return {
    code: data.code,
    movieCredits: data.movie_credits ?? 0,
    episodeCredits: data.episode_credits ?? 0,
    sharesCredited: data.shares_credited ?? 0,
  };
}

export async function getFreeWatchBalance(userId: string): Promise<FreeWatchBalance> {
  if (!supabaseAdmin) return { movieCredits: 0, episodeCredits: 0 };
  const { data } = await supabaseAdmin
    .from('referral_accounts')
    .select('movie_credits, episode_credits')
    .eq('user_id', userId)
    .maybeSingle();
  return {
    movieCredits: data?.movie_credits ?? 0,
    episodeCredits: data?.episode_credits ?? 0,
  };
}

export async function hasFreeUnlock(userId: string, type: FreeWatchType, contentKey: string): Promise<boolean> {
  if (!supabaseAdmin) return false;
  const { data } = await supabaseAdmin
    .from('free_unlocks')
    .select('id')
    .eq('user_id', userId)
    .eq('content_type', type)
    .eq('content_key', contentKey)
    .maybeSingle();
  return !!data;
}
