'use client';

import { useEffect } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { normalizeReferralCode, REFERRAL_PARAM } from '@/lib/referral-config';

/**
 * Mounted once in the root layout. When someone lands on any page through a
 * friend's link (…?ref=CODE), report the visit so the friend earns free
 * watches, then strip ?ref= from the address bar so the visitor doesn't
 * re-share someone else's code.
 */
export default function ReferralCapture() {
  const { user, loading } = useAuth();

  useEffect(() => {
    if (loading || typeof window === 'undefined') return;

    const url = new URL(window.location.href);
    const code = normalizeReferralCode(url.searchParams.get(REFERRAL_PARAM));
    if (!url.searchParams.has(REFERRAL_PARAM)) return;

    url.searchParams.delete(REFERRAL_PARAM);
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash);

    if (!code) return;

    // Only report each code once per browser (the server dedupes too).
    const seenKey = `katiwatch-ref-seen-${code}`;
    try {
      if (localStorage.getItem(seenKey)) return;
      localStorage.setItem(seenKey, '1');
    } catch {
      // storage unavailable (private mode) — the server still dedupes
    }

    (async () => {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (user) {
        // Lets the server ignore people opening their own link.
        const { supabase } = await import('@/lib/supabase');
        const { data } = await supabase.auth.getSession();
        if (data?.session?.access_token) headers.Authorization = `Bearer ${data.session.access_token}`;
      }
      fetch('/api/referral/visit', {
        method: 'POST',
        headers,
        body: JSON.stringify({ code }),
        keepalive: true,
      }).catch(() => {});
    })();
  }, [loading, user]);

  return null;
}
