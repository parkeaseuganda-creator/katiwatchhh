"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Check, Copy, Film, Gift, Share2, Tv, Users } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { useReferral } from "@/lib/hooks/useReferral";
import { REFERRAL_DAILY_CAP, REFERRAL_REWARD, withReferralCode } from "@/lib/referral-config";

const SHARE_MESSAGE = "I'm watching the latest movies and series on KatiWatch. Check it out:";

export default function ReferralPage() {
  const { user, loading: authLoading } = useAuth();
  const { referral, loading, refresh } = useReferral();
  const [origin, setOrigin] = useState("https://www.katiwatch.com");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  // Pick up credits earned while this tab was in the background
  useEffect(() => {
    const onFocus = () => { if (user) refresh(); };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [user]);

  if (!authLoading && !user) {
    return (
      <div className="min-h-[70vh] flex items-center justify-center bg-[#141414] text-white px-4">
        <div className="max-w-md w-full text-center bg-[#1a1a1a] border border-gray-800 rounded-2xl p-8">
          <Gift className="w-10 h-10 text-[#E50914] mx-auto mb-4" />
          <h1 className="text-2xl font-bold mb-2">Share KatiWatch, watch for free</h1>
          <p className="text-gray-400 mb-6">
            Sign in to get your personal link. Every friend who opens it earns you{" "}
            {REFERRAL_REWARD.movieCreditsPerShare} free movie and {REFERRAL_REWARD.episodeCreditsPerShare} free episodes.
          </p>
          <Link href="/signin?redirect=%2Freferral" className="inline-block bg-[#E50914] hover:bg-[#b80710] px-6 py-3 rounded-lg font-semibold">
            Sign in
          </Link>
        </div>
      </div>
    );
  }

  const link = referral ? withReferralCode(`${origin}/`, referral.code) : "";
  const encodedLink = encodeURIComponent(link);
  const encodedText = encodeURIComponent(SHARE_MESSAGE);

  const platforms = [
    { name: "WhatsApp", color: "bg-[#25D366]", href: `https://wa.me/?text=${encodedText}%20${encodedLink}` },
    { name: "Facebook", color: "bg-[#1877F2]", href: `https://www.facebook.com/sharer/sharer.php?u=${encodedLink}` },
    { name: "X", color: "bg-black border border-gray-700", href: `https://twitter.com/intent/tweet?url=${encodedLink}&text=${encodedText}` },
    { name: "Telegram", color: "bg-[#0088cc]", href: `https://t.me/share/url?url=${encodedLink}&text=${encodedText}` },
  ];

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard blocked: the link is still selectable */
    }
  };

  const nativeShare = () => {
    if (navigator.share) {
      navigator.share({ title: "KatiWatch", text: SHARE_MESSAGE, url: link }).catch(() => {});
    } else {
      copy();
    }
  };

  return (
    <div className="min-h-screen bg-[#141414] text-white">
      <div className="relative overflow-hidden bg-gradient-to-b from-[#1a0000] via-[#0d0d0d] to-[#141414] pt-10 pb-12 px-4">
        <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(229,9,20,0.15)_0%,_transparent_70%)]" />
        <div className="relative max-w-3xl mx-auto text-center">
          <div className="inline-flex items-center gap-2 bg-[#E50914]/10 border border-[#E50914]/20 rounded-full px-4 py-1.5 mb-5">
            <Gift className="w-4 h-4 text-[#E50914]" />
            <span className="text-[#E50914] text-xs font-semibold tracking-widest uppercase">Free Watches</span>
          </div>
          <h1 className="text-3xl md:text-5xl font-black mb-4 tracking-tight">Share KatiWatch. Watch for free.</h1>
          <p className="text-gray-400 text-base md:text-lg max-w-xl mx-auto">
            Every friend who opens your link earns you{" "}
            <span className="text-white font-semibold">{REFERRAL_REWARD.movieCreditsPerShare} free movie</span> and{" "}
            <span className="text-white font-semibold">{REFERRAL_REWARD.episodeCreditsPerShare} free episodes</span> of any series.
          </p>
        </div>
      </div>

      <div className="max-w-3xl mx-auto px-4 pb-16 space-y-8">
        {/* Balance */}
        <div className="grid grid-cols-3 gap-3">
          {[
            { label: "Free movies", value: referral?.movieCredits, Icon: Film },
            { label: "Free episodes", value: referral?.episodeCredits, Icon: Tv },
            { label: "Friends joined", value: referral?.sharesCredited, Icon: Users },
          ].map(({ label, value, Icon }) => (
            <div key={label} className="bg-[#1a1a1a] border border-gray-800 rounded-xl p-4 text-center">
              <Icon className="w-5 h-5 text-[#E50914] mx-auto mb-2" />
              <div className="text-2xl md:text-3xl font-bold">{loading ? "–" : value ?? 0}</div>
              <div className="text-xs text-gray-400 mt-1">{label}</div>
            </div>
          ))}
        </div>

        {/* Link + share */}
        <div className="bg-[#1a1a1a] border border-gray-800 rounded-2xl p-5 md:p-6">
          <h2 className="font-semibold mb-3">Your personal link</h2>
          {loading ? (
            <div className="h-12 bg-gray-900 rounded-lg animate-pulse" />
          ) : !referral ? (
            <p className="text-sm text-red-400">We couldn&apos;t load your link. Please refresh the page.</p>
          ) : (
            <>
              <div className="flex items-center gap-2 bg-gray-900 rounded-lg p-2 pl-3 border border-gray-700">
                <input
                  value={link}
                  readOnly
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 min-w-0 bg-transparent text-gray-200 text-sm outline-none"
                  aria-label="Your referral link"
                />
                <button
                  onClick={copy}
                  className="bg-[#E50914] hover:bg-[#b80710] text-white px-4 py-2 rounded-lg text-sm font-bold flex items-center gap-2 flex-shrink-0"
                >
                  {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 mt-4">
                {platforms.map((p) => (
                  <a
                    key={p.name}
                    href={p.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`${p.color} text-white text-sm font-semibold rounded-lg py-3 text-center hover:opacity-90`}
                  >
                    {p.name}
                  </a>
                ))}
                <button
                  onClick={nativeShare}
                  className="bg-gray-800 hover:bg-gray-700 text-white text-sm font-semibold rounded-lg py-3 flex items-center justify-center gap-2 col-span-2 sm:col-span-1"
                >
                  <Share2 className="w-4 h-4" /> More
                </button>
              </div>
              <p className="text-xs text-gray-500 mt-3">
                Tip: the share button on any movie or series page also uses your link.
              </p>
            </>
          )}
        </div>

        {/* How it works */}
        <div className="bg-[#1a1a1a] border border-gray-800 rounded-2xl p-5 md:p-6">
          <h2 className="font-semibold mb-4">How it works</h2>
          <ol className="space-y-4">
            {[
              ["Share your link", "Send it on WhatsApp, Facebook, X, Telegram — anywhere."],
              ["A friend opens it", `You get ${REFERRAL_REWARD.movieCreditsPerShare} free movie + ${REFERRAL_REWARD.episodeCreditsPerShare} free episodes for each new person.`],
              ["Watch free", "Open any premium movie or episode and tap “Use 1 free watch”. It stays unlocked for you."],
            ].map(([title, text], i) => (
              <li key={title} className="flex gap-4">
                <span className="w-8 h-8 rounded-full bg-[#E50914] flex items-center justify-center font-bold flex-shrink-0">{i + 1}</span>
                <div>
                  <div className="font-medium">{title}</div>
                  <div className="text-sm text-gray-400">{text}</div>
                </div>
              </li>
            ))}
          </ol>
          <p className="text-xs text-gray-500 mt-5 leading-relaxed">
            Each person counts once. Opening your own link doesn&apos;t count. You can earn from up to{" "}
            {REFERRAL_DAILY_CAP} new people every 24 hours. Want everything, all the time?{" "}
            <Link href="/payment" className="text-yellow-400 hover:underline">Go Premium</Link>.
          </p>
        </div>
      </div>
    </div>
  );
}
