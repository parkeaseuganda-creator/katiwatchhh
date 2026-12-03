"use client";

import { useSearchParams } from 'next/navigation';
import { useEffect, useState, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import VideoPlayer from '@/components/VideoPlayer';
import { ArrowLeft, AlertCircle, ChevronLeft, ChevronRight, Play, Download } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/components/AuthProvider';
import AuthRequiredModal, { useAuthCheck } from '@/components/AuthRequiredModal';
import { IOSDownloadModal } from '@/components/IOSDownloadModal';
import { EpisodeWithSeason } from '@/lib/supabase';
import { getMovieById, getSeriesById, getEpisodes, requestStream, redeemFreeWatch, requestDownloadUrl } from "@/lib/api";
import FreeWatchModal from '@/components/FreeWatchModal';
import { episodeKey, type FreeWatchBalance, type FreeWatchType } from '@/lib/referral-config';
import { isIOSDevice } from '@/lib/device-utils';

export default function PlayerContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [streamUrl, setStreamUrl] = useState<string>('');
  const [title, setTitle] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [contentData, setContentData] = useState<any>(null);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [allEpisodes, setAllEpisodes] = useState<EpisodeWithSeason[]>([]);
  const [currentEpisodeIndex, setCurrentEpisodeIndex] = useState<number>(-1);
  const [showNextEpisodePrompt, setShowNextEpisodePrompt] = useState(false);
  const [seriesId, setSeriesId] = useState<string | null>(null);
  const [switchingEpisode, setSwitchingEpisode] = useState(false);
  const [showIOSDownloadModal, setShowIOSDownloadModal] = useState(false);
  const [iosDownloadInfo, setIOSDownloadInfo] = useState<{ url: string; filename: string } | null>(null);
  // Tracks the content key for which we have already successfully fetched a stream URL,
  // preventing redundant re-fetches caused by multiple Supabase auth state events
  // (TOKEN_REFRESHED, INITIAL_SESSION, SIGNED_IN) firing for the same user on page load.
  const streamFetchedRef = useRef<string | null>(null);
  // Premium content the user can't play yet: offer a free watch (referral credit)
  const [freeWatch, setFreeWatch] = useState<{
    type: FreeWatchType;
    id: string;
    title: string;
    balance?: FreeWatchBalance;
    episode?: EpisodeWithSeason;
  } | null>(null);

  const { user, loading: authLoading } = useAuth();
  const { checkAuth } = useAuthCheck();

  const contentId = searchParams.get('id');
  const contentType = searchParams.get('type');
  const episodeId = searchParams.get('episodeId');

  useEffect(() => {
    const fetchStreamUrl = async () => {
      if (!contentId || !contentType) {
        setError('Missing content parameters');
        setLoading(false);
        return;
      }

      // Wait for auth to load
      if (authLoading) {
        return;
      }

      // Guard: if we already successfully fetched a stream URL for this exact content,
      // do not re-fetch. This prevents the player from blinking when Supabase fires
      // multiple auth state events (TOKEN_REFRESHED, INITIAL_SESSION, SIGNED_IN) for
      // the same user on page load, each of which would otherwise re-run this effect.
      // We use a ref (not state) because refs are always live in closures — no staleness.
      const fetchKey = `${contentId}-${contentType}-${episodeId ?? 'none'}`;
      if (streamFetchedRef.current === fetchKey) {
        return;
      }

      try {
        let contentTitle = '';
        let contentInfo: any = null;
        let streamSeriesId = contentId;

        if (contentType === 'movie') {
          // Fetch movie display data from API
          const movie = await getMovieById(contentId);

          if (!movie) {
            throw new Error('Movie not found or not published');
          }

          contentInfo = movie;
          contentTitle = movie.title;

        } else if (contentType === 'series') {
          if (!episodeId) {
            throw new Error('Episode ID required for series streaming');
          }

          // In our API, episodeId is a synthetic string like "seriesId:season:1:episode:1"
          // We can parse it, or we can just fetch the series and find the episode
          let actualSeriesId = contentId;
          let seasonNum = 1;
          let episodeNum = 1;
          
          if (episodeId.includes(':season:')) {
            const parts = episodeId.split(':');
            actualSeriesId = parts[0];
            seasonNum = parseInt(parts[2], 10);
            episodeNum = parseInt(parts[4], 10);
          } else {
            // fallback if it's somehow a different format
          }

          const seriesData = await getSeriesById(actualSeriesId);
          if (!seriesData) {
            throw new Error('Series not found or not published');
          }

          const episodes = await getEpisodes(actualSeriesId, seasonNum);
          const episode = episodes.find((e: any) => e.episode_number === episodeNum);

          if (!episode) {
            throw new Error('Episode not found or not published');
          }

          contentInfo = { ...episode, seasonOrder: seasonNum };
          contentTitle = `${seriesData.title || 'Series'} - Season ${seasonNum} - ${episode.title}`;

          // Store series ID for episode navigation
          setSeriesId(actualSeriesId);
          streamSeriesId = actualSeriesId;

          // Set all episodes for navigation
          const allEps = episodes.map((e: any) => ({
             ...e,
             seasonName: `Season ${seasonNum}`,
             seasonOrder: seasonNum,
             season_id: `${actualSeriesId}:season:${seasonNum}`
          })) as unknown as EpisodeWithSeason[];
          setAllEpisodes(allEps);
          const currentIndex = allEps.findIndex(e => e.id === episode.id);
          setCurrentEpisodeIndex(currentIndex);
        }

        setContentData(contentInfo);

        // Sign-in is checked here; premium access (subscription OR a
        // free-watch unlock) is decided by the server in /api/get-video-url.
        const authCheck = checkAuth(contentInfo?.premium);
        if (!authCheck.allowed && authCheck.reason !== 'premium_required') {
          setShowAuthModal(true);
          setLoading(false);
          return;
        }

        const target: { type: FreeWatchType; id: string } = contentType === 'movie'
          ? { type: 'movie', id: contentId }
          : { type: 'episode', id: episodeKey(streamSeriesId, contentInfo.seasonOrder, contentInfo.episode_number) };

        const stream = await requestStream(target.type, target.id);
        if (!stream.ok) {
          if (stream.reason === 'premium_required') {
            setFreeWatch({ ...target, title: contentTitle, balance: stream.freeWatch });
            setTitle(contentTitle);
            setLoading(false);
            return;
          }
          if (stream.reason === 'auth_required') {
            setShowAuthModal(true);
            setLoading(false);
            return;
          }
          throw new Error(stream.message || 'No video URL available');
        }
        const finalStreamUrl = stream.url;

        // Mark this content as successfully fetched so the guard above
        // blocks any subsequent redundant re-fetches from auth state changes.
        streamFetchedRef.current = fetchKey;

        // iOS device handling: Check if video is MKV format
        // iOS Safari cannot play MKV files, so we show download instructions
        if (isIOSDevice() && finalStreamUrl.toLowerCase().includes('.mkv')) {
          const cleanTitle = (contentTitle || 'video').replace(/[^a-zA-Z0-9\s\-_.]/g, '').trim();
          setIOSDownloadInfo({ url: finalStreamUrl, filename: cleanTitle + '.mkv' });
          setShowIOSDownloadModal(true);
          setLoading(false);
          return;
        }

        setStreamUrl(finalStreamUrl);
        setTitle(contentTitle);
        setLoading(false);

      } catch (err) {
        console.error('Error fetching stream URL:', err);
        setError(err instanceof Error ? err.message : 'Failed to setup stream');
        setLoading(false);
      }
    };

    fetchStreamUrl();
  // Use user?.id (not `user`) so new object references for the same logged-in user
  // (e.g. from multiple Supabase auth events) do not cause re-runs.
  // `isPremium` and `streamUrl` are intentionally excluded: isPremium is not used
  // directly (checkAuth reads it internally), and streamUrl would cause a redundant
  // re-run after every successful fetch. The ref-based guard handles idempotency.
  }, [contentId, contentType, episodeId, user?.id, authLoading]);

  // Show an episode in the player (after access was granted by the server)
  const playEpisode = (episode: EpisodeWithSeason, videoUrl: string) => {
    const newUrl = `/player?id=${seriesId || contentId}&type=series&episodeId=${episode.id}`;
    window.history.replaceState({}, '', newUrl);
    setCurrentEpisodeIndex(allEpisodes.findIndex(ep => ep.id === episode.id));
    setStreamUrl(videoUrl);
    setTitle(`${contentData?.title || 'Series'} - ${episode.seasonName} - ${episode.title}`);
  };

  // Spend a free-watch credit, then start playback. Returns an error message or null.
  const handleUseFreeWatch = async (): Promise<string | null> => {
    if (!freeWatch) return null;
    const redeem = await redeemFreeWatch(freeWatch.type, freeWatch.id);
    if (!redeem.ok) {
      if (redeem.reason === 'auth_required') { setFreeWatch(null); setShowAuthModal(true); return null; }
      if (redeem.balance) setFreeWatch({ ...freeWatch, balance: redeem.balance });
      return redeem.message || 'Could not use your free watch. Please try again.';
    }
    const stream = await requestStream(freeWatch.type, freeWatch.id);
    if (!stream.ok) return stream.message || 'Unlocked, but the video could not be loaded. Please try again.';

    if (freeWatch.episode) {
      playEpisode(freeWatch.episode, stream.url);
    } else {
      streamFetchedRef.current = `${contentId}-${contentType}-${episodeId ?? 'none'}`;
      setStreamUrl(stream.url);
    }
    setFreeWatch(null);
    return null;
  };

  // Switch to episode directly without page navigation
  const switchToEpisode = async (episode: EpisodeWithSeason) => {
    try {
      setSwitchingEpisode(true);
      setError(null);

      // Sign-in is checked here; premium access is decided by the server
      const authCheck = checkAuth(episode.premium);
      if (!authCheck.allowed && authCheck.reason !== 'premium_required') {
        setShowAuthModal(true);
        setSwitchingEpisode(false);
        return;
      }

      // SECURITY: Fetch video URL from secure API
      const key = episodeKey(seriesId || contentId || '', episode.seasonOrder || 1, episode.episode_number);
      const stream = await requestStream('episode', key);

      if (!stream.ok) {
        if (stream.reason === 'premium_required') {
          setFreeWatch({ type: 'episode', id: key, title: episode.title, balance: stream.freeWatch, episode });
        } else if (stream.reason === 'auth_required') {
          setShowAuthModal(true);
        } else {
          setError('This episode is not available for watching');
        }
        setSwitchingEpisode(false);
        return;
      }

      playEpisode(episode, stream.url);
      setSwitchingEpisode(false);

    } catch (err) {
      console.error('Error switching episode:', err);
      setError(err instanceof Error ? err.message : 'Failed to switch episode');
      setSwitchingEpisode(false);
    }
  };

  // Navigate to next episode
  const handleNextEpisode = () => {
    if (currentEpisodeIndex >= 0 && currentEpisodeIndex < allEpisodes.length - 1) {
      const nextEpisode = allEpisodes[currentEpisodeIndex + 1];
      switchToEpisode(nextEpisode);
    }
  };

  // Navigate to previous episode
  const handlePreviousEpisode = () => {
    if (currentEpisodeIndex > 0) {
      const prevEpisode = allEpisodes[currentEpisodeIndex - 1];
      switchToEpisode(prevEpisode);
    }
  };

  // Handle video end - show next episode prompt
  const handleVideoEnd = useCallback(() => {
    if (contentType === 'series' && currentEpisodeIndex >= 0 && currentEpisodeIndex < allEpisodes.length - 1) {
      setShowNextEpisodePrompt(true);
    }
  }, [contentType, currentEpisodeIndex, allEpisodes.length]);

  // Auto-play next episode
  const handleAutoPlayNext = () => {
    setShowNextEpisodePrompt(false);
    handleNextEpisode();
  };

  // Get current episode info
  const getCurrentEpisode = () => {
    return currentEpisodeIndex >= 0 ? allEpisodes[currentEpisodeIndex] : null;
  };

  // Get next episode info
  const getNextEpisode = () => {
    return currentEpisodeIndex >= 0 && currentEpisodeIndex < allEpisodes.length - 1
      ? allEpisodes[currentEpisodeIndex + 1]
      : null;
  };

  // Download an episode from the list. The tab is opened synchronously
  // (popup blockers allow it), then pointed at the signed URL once the
  // server has checked the user's plan allows downloads.
  const handleEpisodeDownload = async (episode: EpisodeWithSeason) => {
    const tab = window.open('', '_blank');
    const result = await requestDownloadUrl({
      type: 'episode', id: seriesId || contentId || '', season: episode.seasonOrder || 1, episode: episode.episode_number,
    });
    if (result.ok) {
      if (tab) tab.location.href = result.url;
      else window.location.href = result.url;
      return;
    }
    tab?.close();
    if (result.reason === 'auth_required') setShowAuthModal(true);
    else if (result.reason === 'upgrade_required') router.push('/payment');
    else setError(result.message || 'Could not prepare the download. Please try again.');
  };

  // Navigate to specific episode from list
  const handleEpisodeSelect = (episode: EpisodeWithSeason) => {
    switchToEpisode(episode);
  };

  if (loading) {
    return (
      <div className="fixed inset-0 bg-black flex items-center justify-center px-4">
        <div className="text-center text-white max-w-sm w-full">
          <span className="inline-flex items-center justify-center font-bold tracking-widest text-2xl text-[#E50914]">
  <span className="animate-bounce" style={{ animationDelay: "0ms" }}>.</span>
  <span className="animate-bounce" style={{ animationDelay: "150ms" }}>.</span>
  <span className="animate-bounce" style={{ animationDelay: "300ms" }}>.</span>
</span>
          <h2 className="text-lg sm:text-xl font-semibold mb-2">Loading Video...</h2>
          <p className="text-sm sm:text-base text-gray-400">Please wait while we prepare your stream</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="fixed inset-0 bg-black flex items-center justify-center p-4">
        <div className="max-w-sm sm:max-w-md w-full text-center text-white">
          <AlertCircle className="w-12 h-12 sm:w-16 sm:h-16 text-red-500 mx-auto mb-4" />
          <h2 className="text-xl sm:text-2xl font-bold mb-4">Stream Error</h2>
          <p className="text-sm sm:text-base text-gray-400 mb-6 leading-relaxed">{error}</p>
          <div className="space-y-3">
            <Button
              onClick={() => window.location.reload()}
              className="w-full bg-[#E50914] hover:bg-[#b80710] h-11 text-base font-medium"
            >
              Try Again
            </Button>
            <Button
              onClick={() => router.back()}
              variant="outline"
              className="w-full border-gray-600 text-gray-300 hover:bg-gray-800 h-11 text-base font-medium"
            >
              <ArrowLeft className="w-4 h-4 mr-2" />
              Go Back
            </Button>
          </div>
        </div>
      </div>
    );
  }

  const currentEpisode = getCurrentEpisode();
  const nextEpisode = getNextEpisode();
  const hasPrevious = currentEpisodeIndex > 0;
  const hasNext = currentEpisodeIndex >= 0 && currentEpisodeIndex < allEpisodes.length - 1;

  return (
    <div className="fixed inset-0 bg-black flex flex-col">
      {/* Simplified Top Navigation */}
      <div className="absolute top-2 left-2 z-50">
        <Button
          onClick={() => {
            if (contentType === 'series' && (seriesId || contentId)) {
              router.push(`/series/${seriesId || contentId}`);
            } else {
              router.back();
            }
          }}
          variant="ghost"
          size="sm"
          className="text-white hover:bg-white/20 bg-black/60 backdrop-blur-sm h-8 px-2"
        >
          <ArrowLeft className="w-4 h-4 mr-1" />
          <span className="hidden sm:inline">Back</span>
        </Button>
      </div>

      {/* Video Player Container */}
      <div className="relative" style={{ aspectRatio: '16/9' }}>
        {switchingEpisode && (
          <div className="absolute inset-0 bg-black/80 z-40 flex items-center justify-center">
            <div className="text-center text-white">
              <span className="inline-flex items-center justify-center font-bold tracking-widest text-2xl text-[#E50914]">
  <span className="animate-bounce" style={{ animationDelay: "0ms" }}>.</span>
  <span className="animate-bounce" style={{ animationDelay: "150ms" }}>.</span>
  <span className="animate-bounce" style={{ animationDelay: "300ms" }}>.</span>
</span>
              <p className="text-lg font-semibold">Switching Episode...</p>
            </div>
          </div>
        )}
        <VideoPlayer
          key={`player-${streamUrl}`}
          src={streamUrl}
          title={title}
          onEnded={handleVideoEnd}
          episodes={allEpisodes}
          currentEpisodeIndex={currentEpisodeIndex}
          onEpisodeSelect={handleEpisodeSelect}
          contentType={contentType || undefined}
        />
      </div>

      {/* Bottom Section - Episode Info and List */}
      {contentType === 'series' && (
        <div className="bg-black flex-1 flex flex-col overflow-hidden">
          {/* Current Episode Title */}
          {currentEpisode && (
            <div className="p-3 border-b border-gray-800">
              <div className="flex items-center justify-between">
                <div className="flex-1 min-w-0">
                  <h2 className="text-white font-semibold text-lg truncate">
                    {currentEpisode.title}
                  </h2>
                  <p className="text-gray-400 text-sm">
                    {currentEpisode.seasonName} • Episode {currentEpisode.episode_number}
                  </p>
                </div>

                {/* Navigation Controls */}
                <div className="flex gap-2 ml-4">
                  <Button
                    onClick={handlePreviousEpisode}
                    disabled={!hasPrevious}
                    variant="ghost"
                    size="sm"
                    className="text-white hover:bg-gray-800 h-8 w-8 p-0 disabled:opacity-50"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </Button>
                  <Button
                    onClick={handleNextEpisode}
                    disabled={!hasNext}
                    variant="ghost"
                    size="sm"
                    className="text-white hover:bg-gray-800 h-8 w-8 p-0 disabled:opacity-50"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            </div>
          )}

          {/* Episode List */}
          {allEpisodes.length > 0 && (
            <div className="flex-1 overflow-y-auto">
              <div className="p-2">
                <div className="grid grid-cols-1 gap-1">
                  {allEpisodes.map((episode, index) => {
                    const isCurrentEpisode = index === currentEpisodeIndex;
                    const isPremiumEpisode = episode.premium;
                    const access = checkAuth(isPremiumEpisode);
                    const canAccess = access.allowed;
                    // Premium-locked episodes stay tappable: the server may have
                    // a free-watch unlock for them, or we offer one.
                    const canTap = canAccess || access.reason === 'premium_required';

                    return (
                      <div
                        key={episode.id}
                        className={`group p-2 rounded cursor-pointer transition-colors ${isCurrentEpisode
                          ? 'bg-[#E50914]/20 border border-[#E50914]/30'
                          : canTap
                            ? 'hover:bg-gray-800'
                            : 'opacity-60'
                          }`}
                        onClick={() => canTap && handleEpisodeSelect(episode)}
                      >
                        <div className="flex items-center gap-3">
                          {/* Episode Thumbnail */}
                          <div className="relative w-12 h-8 bg-gray-700 rounded overflow-hidden flex-shrink-0">
                            {episode.thumbnail_url ? (
                              <img
                                src={episode.thumbnail_url}
                                alt={episode.title}
                                className="w-full h-full object-cover"
                                onError={(e) => {
                                  // Fallback to episode number if image fails to load
                                  e.currentTarget.style.display = 'none';
                                  e.currentTarget.nextElementSibling?.classList.remove('hidden');
                                }}
                              />
                            ) : null}
                            <div className={`${episode.thumbnail_url ? 'hidden' : ''} absolute inset-0 flex items-center justify-center`}>
                              <div className={`w-6 h-4 rounded flex items-center justify-center text-xs font-bold ${isCurrentEpisode
                                ? 'bg-[#E50914] text-white'
                                : 'bg-gray-600 text-gray-300'
                                }`}>
                                {episode.episode_number}
                              </div>
                            </div>
                            {/* Play indicator overlay */}
                            {isCurrentEpisode && (
                              <div className="absolute inset-0 bg-black/50 flex items-center justify-center">
                                <Play className="w-3 h-3 text-white" />
                              </div>
                            )}
                          </div>

                          {/* Episode Info */}
                          <div className="flex-1 min-w-0 flex items-center justify-between">
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-white text-sm font-medium truncate">
                                  {episode.title}
                                </span>
                                {isPremiumEpisode && (
                                  <span className="text-xs bg-[#E50914] text-white px-1 py-0.5 rounded flex-shrink-0">
                                    Premium
                                  </span>
                                )}
                                {isCurrentEpisode && (
                                  <Play className="w-3 h-3 text-[#E50914] flex-shrink-0" />
                                )}
                              </div>
                              <div className="text-xs text-gray-400">
                                {episode.seasonName}
                              </div>
                              {!canAccess && (
                                <div className="text-xs text-red-400">
                                  {access.reason === 'premium_required' ? 'Premium · tap to watch free or subscribe' : 'Login Required'}
                                </div>
                              )}
                            </div>

                            {/* Download Button (shows on hover) */}
                            {canAccess && (
                              <button
                                className="opacity-0 group-hover:opacity-100 p-2 text-gray-400 hover:text-white transition-opacity shrink-0"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleEpisodeDownload(episode);
                                }}
                                title="Download"
                              >
                                <Download className="w-5 h-5" />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>
      )}


      {/* Next Episode Prompt Modal */}
      {showNextEpisodePrompt && nextEpisode && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-4">
          <div className="bg-gray-900 rounded-xl border border-[#E50914] shadow-xl max-w-md w-full text-center p-6">
            <h2 className="text-2xl font-bold mb-3 text-[#E50914]">Episode Ended</h2>
            <p className="mb-4 text-gray-200">
              Up next: <span className="font-semibold">{nextEpisode.seasonName} - Episode {nextEpisode.episode_number}</span>
            </p>
            <p className="mb-6 text-gray-300 font-medium">{nextEpisode.title}</p>

            <div className="flex gap-3">
              <Button
                onClick={handleAutoPlayNext}
                className="flex-1 bg-[#E50914] hover:bg-[#b80710] h-12 text-base font-medium"
              >
                <Play className="w-5 h-5 mr-2" />
                Play Next Episode
              </Button>
              <Button
                onClick={() => setShowNextEpisodePrompt(false)}
                variant="outline"
                className="flex-1 border-gray-600 text-gray-300 hover:bg-gray-800 h-12 text-base font-medium"
              >
                Stay Here
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Authentication Modal */}
      <AuthRequiredModal
        isOpen={showAuthModal}
        onClose={() => setShowAuthModal(false)}
        action="play"
        requirePremium={Boolean(contentData?.premium)}
      />

      {/* Free watch (referral credit) / go premium */}
      <FreeWatchModal
        isOpen={!!freeWatch}
        type={freeWatch?.type ?? 'movie'}
        balance={freeWatch?.balance}
        title={freeWatch?.title}
        onUnlock={handleUseFreeWatch}
        onClose={() => setFreeWatch(null)}
      />

      {/* iOS Download Modal */}
      {iosDownloadInfo && (
        <IOSDownloadModal
          isOpen={showIOSDownloadModal}
          onClose={() => {
            setShowIOSDownloadModal(false);
            setIOSDownloadInfo(null);
          }}
          downloadUrl={iosDownloadInfo.url}
          filename={iosDownloadInfo.filename}
        />
      )}
    </div>
  );
}

