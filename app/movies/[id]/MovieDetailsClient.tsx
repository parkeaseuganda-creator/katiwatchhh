"use client";

import React, { useEffect, useState, useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import Image from "next/image";
import { useAuth } from "@/components/AuthProvider";
import { MovieWithVJ } from "@/lib/supabase";
import AuthRequiredModal, { useAuthCheck } from "@/components/AuthRequiredModal";
import { IOSDownloadModal } from "@/components/IOSDownloadModal";
import { FullPageSpinner } from "@/components/LoadingSpinner";
import { Button } from "@/components/ui/button";
import { NetflixCard } from "@/components/NetflixCard";
import VideoPlayer from "@/components/VideoPlayer";
import { MovieCast } from "@/components/MovieCast";
import { Play, Download, Check, ThumbsUp, Share2 } from "lucide-react";
import { useUserPreferences } from "@/lib/hooks/useUserPreferences";
import FreeWatchModal from "@/components/FreeWatchModal";
import type { FreeWatchBalance } from "@/lib/referral-config";
import { openDownload, type DownloadResult } from "@/lib/api";

export default function MovieDetailsClient() {
  const params = useParams();
  const router = useRouter();
  const { user, loading: authLoading, isPremium } = useAuth();
  const { checkAuth } = useAuthCheck();

  const [movie, setMovie] = useState<MovieWithVJ | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [related, setRelated] = useState<MovieWithVJ[]>([]);
  const [genres, setGenres] = useState<{ id: string; name: string }[]>([]);
  const [relatedLoaded, setRelatedLoaded] = useState(false);
  const [trailerUrl, setTrailerUrl] = useState("");
  const [streamUrl, setStreamUrl] = useState("");
  const [showIOSDownloadModal, setShowIOSDownloadModal] = useState(false);
  const [downloadFilename, setDownloadFilename] = useState("");
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authAction, setAuthAction] = useState<"play" | "download">("play");
  const [activeTab, setActiveTab] = useState<"more" | "cast">("more");
  // Premium movie, no subscription: offer a free watch (earned by sharing)
  const [freeWatchBalance, setFreeWatchBalance] = useState<FreeWatchBalance | null>(null);
  const [showFreeWatch, setShowFreeWatch] = useState(false);
  const [unlockedFree, setUnlockedFree] = useState(false);

  const { watchHistory, addToWatchlist, removeFromWatchlist, isInWatchlist, updateWatchProgress } = useUserPreferences();
  const progress = movie ? watchHistory[movie.id] : null;
  const initialTime = progress ? progress.progress : 0;
  const isWatchlisted = movie ? isInWatchlist(movie.id) : false;

  const dataFetchedRef = React.useRef<string | null>(null);
  const hasRights = movie ? (checkAuth(movie.premium).allowed || (unlockedFree && !!user)) : false;

  useEffect(() => {
    async function fetchData() {
      if (!params?.id || dataFetchedRef.current === params.id) return;
      setLoading(true);
      setError(null);

      const api = await import("@/lib/api");
      const data = await api.getMovieById(params.id as string) as MovieWithVJ;
      if (!data) { setError("Movie not found"); setLoading(false); return; }
      setMovie(data);

      fetch("/api/track-view", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contentId: params.id, contentType: "movie", userId: user?.id || null }),
      }).catch(() => {});

      // Fetch trailer separately — shown in its own section
      try {
        const trailers = await api.getMovieTrailers(params.id as string);
        if (trailers?.[0]?.key) setTrailerUrl(`https://www.youtube.com/watch?v=${trailers[0].key}`);
      } catch {}

      // Fetch stream for the main player is deferred until user clicks Watch Now
      
      setLoading(false);

      if ((data.genre_ids?.length ?? 0) > 0) {
        setGenres((data.genre_ids ?? []).map(g => ({ id: g, name: g.charAt(0).toUpperCase() + g.slice(1) })));
        try { const r = await api.getRelatedMoviesByGenre(params.id as string, data.genre_ids ?? [], 8); setRelated((r || []) as unknown as MovieWithVJ[]); } catch {}
      }
      setRelatedLoaded(true);
      dataFetchedRef.current = params.id as string;
    }
    fetchData();
  }, [params?.id, user?.id, isPremium]);

  const handleTimeUpdate = useCallback((currentTime: number, duration: number) => {
    if (movie && hasRights) {
      updateWatchProgress({ id: movie.id, type: "movie", progress: currentTime, duration, timestamp: Date.now(), title: movie.title, poster_url: movie.thumbnail_url || movie.cover_image_url });
    }
  }, [movie, hasRights, updateWatchProgress]);

  const handleWatchClick = async () => {
    if (!hasRights) {
      const r = checkAuth(movie?.premium ?? false);
      if (r.reason === "auth_required" || r.reason === "loading") { setAuthAction("play"); setShowAuthModal(true); return; }
      // premium_required: the server decides (it may already be unlocked with a free watch)
    }

    // Fetch stream url here so video player only mounts after tapping "Watch Now"
    if (!streamUrl && movie) {
      try {
        const api = await import("@/lib/api");
        const stream = await api.requestStream("movie", movie.id);
        if (stream.ok) {
          setStreamUrl(stream.url);
          if (stream.accessVia === "free_watch") setUnlockedFree(true);
          // Scroll to player after a short delay to ensure it's mounted
          setTimeout(() => {
            window.scrollTo({ top: 0, behavior: "smooth" });
          }, 100);
        } else if (stream.reason === "premium_required") {
          setFreeWatchBalance(stream.freeWatch ?? null);
          setShowFreeWatch(true);
        } else if (stream.reason === "auth_required") {
          setAuthAction("play"); setShowAuthModal(true);
        }
      } catch (err) {
        console.error("Failed to load stream", err);
      }
    } else {
      // Stream URL already loaded, just scroll to top
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  };

  const handleUseFreeWatch = async (): Promise<string | null> => {
    if (!movie) return null;
    const api = await import("@/lib/api");
    const redeem = await api.redeemFreeWatch("movie", movie.id);
    if (!redeem.ok) {
      if (redeem.balance) setFreeWatchBalance(redeem.balance);
      return redeem.message || "Could not use your free watch. Please try again.";
    }
    const stream = await api.requestStream("movie", movie.id);
    if (!stream.ok) return stream.message || "Unlocked, but the video could not be loaded. Please try again.";
    setUnlockedFree(true);
    setShowFreeWatch(false);
    setStreamUrl(stream.url);
    setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 100);
    return null;
  };

  const handleDownload = async () => {
    if (!movie) return;
    if (!user?.id) { setAuthAction("download"); setShowAuthModal(true); return; }

    // Plan check only; the signed link is fetched when the user clicks
    // "Start Download" (it expires, so it must not sit in the dialog).
    const api = await import("@/lib/api");
    const access = await api.checkDownloadAccess({ type: "movie", id: movie.id });
    if (!handleDownloadFailure(access)) return;

    const clean = movie.title?.replace(/[^a-zA-Z0-9\s\-_.]/g, "").trim() || "video";
    setDownloadFilename(clean + ".mp4");
    setShowIOSDownloadModal(true);
  };

  /** Returns true if the result is OK; otherwise shows the right prompt. */
  const handleDownloadFailure = (result: DownloadResult): boolean => {
    if (result.ok) return true;
    if (result.reason === "auth_required") { setAuthAction("download"); setShowAuthModal(true); }
    else if (result.reason === "upgrade_required") router.push("/payment");
    else alert(result.message || "Could not prepare the download. Please try again.");
    return false;
  };

  const startDownload = () => {
    if (!movie) return;
    openDownload({ type: "movie", id: movie.id }).then(handleDownloadFailure);
  };

  useEffect(() => {
    if (showIOSDownloadModal) {
      document.body.style.overflow = "hidden";
      return () => {
        document.body.style.overflow = "";
      };
    } else {
      document.body.style.overflow = "";
    }
  }, [showIOSDownloadModal]);

  if (loading || authLoading) return <FullPageSpinner text="Loading movie details..." />;
  if (error || !movie) {
    return (
      <div className="min-h-screen bg-[#141414] text-white flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold mb-4">{error || "Movie Not Found"}</h1>
          <Button className="bg-[#E50914] hover:bg-[#b80710]" onClick={() => router.push("/")}>Back to Home</Button>
        </div>
      </div>
    );
  }

  const coverImage = movie.cover_image_url || `https://via.placeholder.com/1920x1080/141414/e50914?text=${encodeURIComponent(movie.title)}`;
  const releaseYear = movie.release_date ? new Date(typeof movie.release_date === "string" ? movie.release_date.replace(/ /g, "T") : movie.release_date).getFullYear() : "2024";
  const duration = movie.duration ? `${Math.floor(movie.duration / 60)}h ${movie.duration % 60}m` : null;

  return (
    <div className="min-h-screen bg-[#141414] text-white">

      {/* Hero — main stream player or cover image */}
      <section className="relative w-full aspect-video bg-black max-h-[85vh]">
        {streamUrl ? (
          <VideoPlayer
            src={streamUrl}
            title={movie.title}
            poster={coverImage}
            initialTime={initialTime}
            onTimeUpdate={handleTimeUpdate}
          />
        ) : (
          <div className="w-full h-full relative">
            <Image src={coverImage} alt={movie.title} fill className="object-cover" priority />
            <div className="absolute inset-0 bg-black/50" />
            <button onClick={() => router.back()} className="absolute top-4 left-4 z-10 text-white">
              <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <button onClick={handleWatchClick} className="absolute inset-0 flex items-center justify-center z-10">
              <div className="w-16 h-16 rounded-full border-2 border-white flex items-center justify-center bg-black/30 hover:bg-black/50 transition-colors">
                <Play className="w-7 h-7 text-white fill-white ml-1" />
              </div>
            </button>
          </div>
        )}
      </section>

      {/* Details */}
      <section className="px-4 pt-5 pb-2">
        <h1 className="text-2xl font-bold text-white mb-2">{movie.title}</h1>

        {/* Meta */}
        <div className="flex items-center gap-3 text-sm mb-3 flex-wrap">
          <span className="text-[#46d369] font-bold">98% Match</span>
          <span className="text-gray-300">{releaseYear}</span>
          <span className="border border-gray-500 text-gray-300 text-xs px-1">18+</span>
          {duration && <span className="text-gray-300">{duration}</span>}
          {genres.length > 0 && <span className="text-gray-400 text-xs">{genres.slice(0, 2).map(g => g.name).join(" • ")}</span>}
        </div>

        {/* Description */}
        <p className="text-gray-200 text-sm leading-relaxed mb-4">
          {movie.description || "No description provided."}
        </p>

        {/* Action buttons */}
        <div className="flex items-center gap-6 py-4 border-b border-gray-800">
          <button
            onClick={() => isWatchlisted ? removeFromWatchlist(movie.id) : addToWatchlist(movie.id, "movie")}
            className="flex flex-col items-center gap-1 text-gray-300 hover:text-white transition-colors"
          >
            <Check className={`w-6 h-6 ${isWatchlisted ? "text-white" : "text-gray-300"}`} />
            <span className="text-xs">My List</span>
          </button>
          <button className="flex flex-col items-center gap-1 text-gray-300 hover:text-white transition-colors">
            <ThumbsUp className="w-6 h-6" />
            <span className="text-xs">Rate</span>
          </button>
          <button
            onClick={() => {
              if (navigator.share) navigator.share({ title: movie.title, url: window.location.href }).catch(() => {});
              else navigator.clipboard.writeText(window.location.href).catch(() => {});
            }}
            className="flex flex-col items-center gap-1 text-gray-300 hover:text-white transition-colors"
          >
            <Share2 className="w-6 h-6" />
            <span className="text-xs">Share</span>
          </button>
          <button
            onClick={handleDownload}
            className="flex flex-col items-center gap-1 text-gray-300 hover:text-white transition-colors"
          >
            <Download className="w-6 h-6" />
            <span className="text-xs">Download</span>
          </button>
        </div>

        {/* Watch Now button */}
        <div className="py-4">
          <button
            onClick={handleWatchClick}
            className="w-full flex items-center justify-center gap-2 bg-[#E50914] hover:bg-[#c8000f] text-white font-bold py-3 rounded text-sm transition-colors"
          >
            <Play className="w-5 h-5 fill-white" /> Watch Now
          </button>
        </div>
      </section>

      {/* Trailer Section — auto-plays below the action buttons */}
      {trailerUrl && (
        <section className="px-4 pb-4">
          <h2 className="text-sm font-bold uppercase tracking-widest text-gray-400 mb-3">Trailer</h2>
          <div className="relative w-full pt-[56.25%] bg-black overflow-hidden">
            <iframe
              src={`https://www.youtube.com/embed/${trailerUrl.match(/(?:youtu\.be\/|watch\?v=)([^&?]+)/)?.[1]}?autoplay=1&mute=1&rel=0&modestbranding=1`}
              title={`${movie.title} — Trailer`}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
              allowFullScreen
              className="absolute inset-0 w-full h-full border-0"
            />
          </div>
        </section>
      )}

      {/* Tabs */}
      <section className="px-4 mt-2">
        <div className="flex gap-6 border-b border-gray-800 mb-4">
          <button
            onClick={() => setActiveTab("more")}
            className={`pb-2 text-sm font-bold uppercase tracking-wider transition-colors relative ${activeTab === "more" ? "text-white" : "text-gray-500 hover:text-gray-300"}`}
          >
            More Like This
            {activeTab === "more" && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#E50914]" />}
          </button>
          <button
            onClick={() => setActiveTab("cast")}
            className={`pb-2 text-sm font-bold uppercase tracking-wider transition-colors relative ${activeTab === "cast" ? "text-white" : "text-gray-500 hover:text-gray-300"}`}
          >
            Cast &amp; Crew
            {activeTab === "cast" && <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-[#E50914]" />}
          </button>
        </div>

        {activeTab === "more" && (
          <div className="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8 gap-x-2 gap-y-4 pb-8">
            {related.length > 0 ? related.map(r => (
              <NetflixCard key={r.id} content={r} type="movie" />
            )) : relatedLoaded ? (
              <p className="text-gray-500 text-sm col-span-3 py-8 text-center">No similar movies found.</p>
            ) : (
              Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="pt-[150%] rounded bg-gray-800/40 animate-pulse" />
              ))
            )}
          </div>
        )}

        {activeTab === "cast" && (
          <div className="pb-8">
            <MovieCast title={movie.title} hideTitle />
          </div>
        )}
      </section>

      <AuthRequiredModal 
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        action={authAction}
        requirePremium={authAction === 'download'}
      />

      <FreeWatchModal
        isOpen={showFreeWatch}
        type="movie"
        balance={freeWatchBalance}
        title={movie.title}
        onUnlock={handleUseFreeWatch}
        onClose={() => setShowFreeWatch(false)}
      />

      <IOSDownloadModal
        isOpen={showIOSDownloadModal}
        onClose={() => setShowIOSDownloadModal(false)}
        onStart={startDownload}
        filename={downloadFilename}
      />

      {/* Download Modal - Global Viewport Centered */}
    </div>
  );
}
