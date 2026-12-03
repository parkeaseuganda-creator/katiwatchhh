'use client';

import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '@/components/AuthProvider';
import type { FreeWatchBalance } from '@/lib/referral-config';

export interface ReferralInfo extends FreeWatchBalance {
  code: string;
  sharesCredited: number;
  reward: { movieCreditsPerShare: number; episodeCreditsPerShare: number };
  dailyCap: number;
}

// One request per page load, shared by every component that asks
// (ShareButton appears several times on a page).
let cache: { userId: string; promise: Promise<ReferralInfo | null> } | null = null;

async function fetchReferral(): Promise<ReferralInfo | null> {
  const { supabase } = await import('@/lib/supabase');
  const { data } = await supabase.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) return null;
  const res = await fetch('/api/referral', {
    headers: { Authorization: `Bearer ${token}` },
    cache: 'no-store',
  });
  if (!res.ok) return null;
  return res.json();
}

/** The signed-in user's referral code + free-watch balance (null when signed out). */
export function useReferral() {
  const { user, loading: authLoading } = useAuth();
  const [info, setInfo] = useState<ReferralInfo | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (force = false) => {
    if (!user) {
      setInfo(null);
      setLoading(false);
      return;
    }
    if (force || !cache || cache.userId !== user.id) {
      cache = { userId: user.id, promise: fetchReferral().catch(() => null) };
    }
    setLoading(true);
    const result = await cache.promise;
    setInfo(result);
    setLoading(false);
  }, [user]);

  useEffect(() => {
    if (!authLoading) load();
  }, [authLoading, load]);

  return {
    referral: info,
    loading: authLoading || loading,
    refresh: () => load(true),
  };
}
