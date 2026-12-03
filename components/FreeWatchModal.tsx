'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Crown, Gift, Share2, X } from 'lucide-react';
import type { FreeWatchBalance, FreeWatchType } from '@/lib/referral-config';
import { REFERRAL_REWARD } from '@/lib/referral-config';

interface FreeWatchModalProps {
  isOpen: boolean;
  type: FreeWatchType;
  balance: FreeWatchBalance | null | undefined;
  title?: string;
  /** Spend a credit and start playback. Return an error message on failure. */
  onUnlock: () => Promise<string | null>;
  onClose: () => void;
}

/**
 * Shown when a signed-in user without a subscription opens premium content.
 * Offers a free watch (earned by sharing) if they have one, otherwise
 * explains how to earn one, alongside the regular "Go Premium" option.
 */
export default function FreeWatchModal({ isOpen, type, balance, title, onUnlock, onClose }: FreeWatchModalProps) {
  const [unlocking, setUnlocking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isOpen) return null;

  const available = type === 'movie' ? balance?.movieCredits ?? 0 : balance?.episodeCredits ?? 0;
  const noun = type === 'movie' ? 'movie' : 'episode';

  const handleUnlock = async () => {
    setUnlocking(true);
    setError(null);
    const err = await onUnlock();
    setUnlocking(false);
    if (err) setError(err);
  };

  return (
    <div className="fixed inset-0 bg-black/80 z-[1000] flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-[#1a1a1a] rounded-2xl max-w-md w-full p-6 shadow-2xl border border-gray-800 relative"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="free-watch-title"
      >
        <button onClick={onClose} className="absolute top-4 right-4 text-gray-400 hover:text-white" aria-label="Close">
          <X className="w-5 h-5" />
        </button>

        <div className="w-12 h-12 rounded-full bg-[#E50914]/15 flex items-center justify-center mb-4">
          <Gift className="w-6 h-6 text-[#E50914]" />
        </div>

        <h3 id="free-watch-title" className="text-xl font-bold text-white mb-1">
          {available > 0 ? `Watch this ${noun} free` : 'This is premium content'}
        </h3>
        {title && <p className="text-gray-400 text-sm mb-4 line-clamp-2">{title}</p>}

        {available > 0 ? (
          <>
            <p className="text-gray-300 text-sm mb-5">
              You have <span className="text-white font-semibold">{available} free {noun}{available === 1 ? '' : 's'}</span> from
              sharing KatiWatch. Use one to unlock this {noun} — it stays unlocked for you.
            </p>
            <button
              onClick={handleUnlock}
              disabled={unlocking}
              className="w-full bg-[#E50914] hover:bg-[#b80710] disabled:opacity-60 text-white font-bold py-3 rounded-lg transition-colors mb-3"
            >
              {unlocking ? 'Unlocking…' : `Use 1 free ${noun}`}
            </button>
          </>
        ) : (
          <div className="bg-black/40 border border-gray-800 rounded-xl p-4 mb-5">
            <p className="text-gray-300 text-sm">
              <span className="text-white font-semibold">Share KatiWatch, watch for free.</span> Every friend who opens
              your link earns you <span className="text-white">{REFERRAL_REWARD.movieCreditsPerShare} free movie</span> and{' '}
              <span className="text-white">{REFERRAL_REWARD.episodeCreditsPerShare} free episodes</span>.
            </p>
            <Link
              href="/referral"
              className="mt-3 w-full inline-flex items-center justify-center gap-2 bg-[#E50914] hover:bg-[#b80710] text-white font-bold py-3 rounded-lg transition-colors"
            >
              <Share2 className="w-4 h-4" />
              Share &amp; earn free watches
            </Link>
          </div>
        )}

        {error && <p className="text-red-400 text-sm mb-3">{error}</p>}

        <Link
          href="/payment"
          className="w-full inline-flex items-center justify-center gap-2 border border-yellow-600/60 text-yellow-400 hover:bg-yellow-600/10 font-semibold py-3 rounded-lg transition-colors"
        >
          <Crown className="w-4 h-4" />
          Go Premium — watch everything
        </Link>

        {available > 0 && (
          <Link href="/referral" className="block text-center text-xs text-gray-400 hover:text-white mt-4">
            Earn more free watches by sharing
          </Link>
        )}
      </div>
    </div>
  );
}
