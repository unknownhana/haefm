// AuraStream Core App: Hybrid Player (YouTube + Audius + Local MP3), Search, Synced Lyrics, Playlists
(() => {
  const LIKED_KEY = "aurastream_liked_v1";
  const PLAYLISTS_KEY = "aurastream_playlists_v1";
  const CLOUD_TRACKS_KEY = "haefm_cloud_tracks_v1";
  const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  function getFallbackCover() {
    return window.AuraStudio?.getDefaultCover ? window.AuraStudio.getDefaultCover() : "/haefm-cover.svg";
  }

  const audioEl = document.getElementById("html5-audio");
  let ytPlayer = null;
  let ytReady = false;
  let pendingYtTrack = null;

  let currentTrack = null;
  let isPlaying = false;
  let isSeeking = false;
  let shuffle = false;
  let repeatMode = "off"; // off | all | one
  let volume = 80;
  let muted = false;

  let queue = [];
  let queueIndex = -1;
  let homeTracks = [];
  let searchResults = [];
  let localTracks = loadJSON(CLOUD_TRACKS_KEY, []);
  let likedTracks = loadJSON(LIKED_KEY, []);
  let playlists = loadJSON(PLAYLISTS_KEY, [
    { id: "pl_chill", name: "Chill Đêm Khuya", tracks: [] },
  ]);
  let activePlaylistId = null;
  let searchSource = "all";
  let lastSearchQuery = "";
  let hlsInstance = null;
  let radioStations = [];
  let radioLoaded = false;
  let myWaveActive = false;
  let sleepTimerEndAt = 0;
  let sleepStopAfterTrack = false;
  let sleepTimerInterval = null;
  let currentArtistTracks = [];

  // Feature 2 & 3: Playback Speed, Chill FX (Slowed+Reverb / Nightcore), and Crossfade
  let playbackSpeed = Math.max(0.75, Math.min(1.5, Number(localStorage.getItem("haefm_speed_v1") || "1") || 1));
  let chillFxMode = localStorage.getItem("haefm_chill_fx_v1") || "normal"; // normal | slowed | nightcore
  let crossfadeSec = Math.max(0, Math.min(10, Number(localStorage.getItem("haefm_crossfade_v1") || "0") || 0));
  let crossfadeTriggeredForId = null;
  let fadeInTimer = null;

  // Feature 4: Recently Played History & Listening Stats
  const HISTORY_KEY = "haefm_history_v1";
  const STATS_KEY = "haefm_stats_v1";
  let listeningHistory = [];
  let listeningStats = { totalSeconds: 0, playCount: 0, tracks: {}, artists: {} };
  try {
    const h = JSON.parse(localStorage.getItem(HISTORY_KEY) || "[]");
    if (Array.isArray(h)) listeningHistory = h;
    const s = JSON.parse(localStorage.getItem(STATS_KEY) || "null");
    if (s && typeof s === "object") {
      listeningStats = {
        totalSeconds: Number(s.totalSeconds) || 0,
        playCount: Number(s.playCount) || 0,
        tracks: s.tracks || {},
        artists: s.artists || {},
      };
    }
  } catch (_) {}

  function saveHistoryAndStats() {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(listeningHistory.slice(0, 120)));
      localStorage.setItem(STATS_KEY, JSON.stringify(listeningStats));
    } catch (_) {}
  }

  function recordTrackPlay(track) {
    if (!track || !track.id || track.source === "radio") return;
    const entry = {
      id: track.id,
      title: track.title || "Unknown",
      artist: track.artist || "Unknown",
      cover: track.cover || "",
      source: track.source,
      videoId: track.videoId || "",
      streamUrl: track.streamUrl || "",
      duration: track.duration || 0,
      durationText: track.durationText || "",
      playedAt: Date.now(),
    };
    listeningHistory = [entry, ...listeningHistory.filter((x) => x.id !== entry.id)].slice(0, 120);
    listeningStats.playCount = (listeningStats.playCount || 0) + 1;
    const prevT = listeningStats.tracks[entry.id] || { count: 0, track: entry };
    listeningStats.tracks[entry.id] = { count: prevT.count + 1, track: entry };
    const cleanArtist = String(entry.artist || "").split(/,|&|feat\.|ft\./i)[0].trim();
    if (cleanArtist && cleanArtist.toLowerCase() !== "unknown") {
      listeningStats.artists[cleanArtist] = (listeningStats.artists[cleanArtist] || 0) + 1;
    }
    saveHistoryAndStats();
    const badge = document.getElementById("history-count-badge");
    if (badge) badge.textContent = String(listeningHistory.length);
  }

  function applyPlaybackSpeedAndFx() {
    const preservePitch = chillFxMode === "normal";
    try {
      audioEl.preservesPitch = preservePitch;
      audioEl.webkitPreservesPitch = preservePitch;
      audioEl.mozPreservesPitch = preservePitch;
      audioEl.playbackRate = playbackSpeed;
    } catch (_) {}
    if (ytReady && ytPlayer && typeof ytPlayer.setPlaybackRate === "function") {
      try {
        // YouTube supports 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2
        const allowed = [0.75, 1, 1.25, 1.5];
        const nearest = allowed.reduce((a, b) => (Math.abs(b - playbackSpeed) < Math.abs(a - playbackSpeed) ? b : a));
        ytPlayer.setPlaybackRate(nearest);
      } catch (_) {}
    }
  }

  function setEffectiveVolume(pct) {
    const clamped = muted ? 0 : Math.max(0, Math.min(100, pct));
    audioEl.volume = clamped / 100;
    if (ytReady && ytPlayer && typeof ytPlayer.setVolume === "function") {
      try { ytPlayer.setVolume(Math.round(clamped)); } catch (_) {}
    }
  }

  function startFadeInIfCrossfade() {
    if (fadeInTimer) { clearInterval(fadeInTimer); fadeInTimer = null; }
    if (crossfadeSec <= 0 || muted) {
      setEffectiveVolume(volume);
      return;
    }
    const steps = 16;
    const stepMs = Math.max(50, Math.min(160, (Math.min(crossfadeSec, 3.5) * 1000) / steps));
    let i = 1;
    setEffectiveVolume(Math.max(5, volume * 0.12));
    fadeInTimer = setInterval(() => {
      i++;
      const frac = Math.min(1, i / steps);
      setEffectiveVolume(volume * frac);
      if (frac >= 1) {
        clearInterval(fadeInTimer);
        fadeInTimer = null;
      }
    }, stepMs);
  }

  function playTrackNext(track) {
    if (!track) return;
    const existingIdx = queue.findIndex((q) => q.id === track.id);
    if (existingIdx !== -1 && existingIdx !== queueIndex) {
      queue.splice(existingIdx, 1);
      if (existingIdx < queueIndex) queueIndex--;
    }
    const insertAt = queueIndex >= 0 ? queueIndex + 1 : 0;
    queue.splice(insertAt, 0, track);
    renderQueue();
    const isVi = (localStorage.getItem("haefm_lang") || "en") === "vi";
    window.showToast?.(isVi ? `Sẽ phát tiếp theo: "${track.title}" ✓` : `Up next: "${track.title}" ✓`);
  }

  async function syncDiscordPresence(playing, showStatus = false) {
    if (!["127.0.0.1", "localhost"].includes(window.location.hostname)) return;
    const clientId = (localStorage.getItem("haefm_discord_id_v1") || "").trim();
    try {
      const res = await fetch("/api/discord", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: currentTrack?.title || "haeFM",
          artist: currentTrack?.artist || "Personal Music Space",
          cover: currentTrack?.cover || "",
          playing: Boolean(playing),
          elapsed: Math.floor(getCurrentTime() || 0),
          duration: Math.floor(getDuration() || 0),
          clientId,
        }),
      });
      const data = await res.json();
      if (showStatus) {
        window.showToast?.(data.ok ? "Discord Rich Presence connected ✓" : `Discord: ${data.detail || "Not connected"}`);
      }
    } catch (_) {}
  }

  function destroyHls() {
    if (hlsInstance) {
      try { hlsInstance.destroy(); } catch (_) {}
      hlsInstance = null;
    }
  }

  let syncedLyrics = []; // [{ time: sec, text: str }]
  let plainLyrics = "";
  let activeLyricIdx = -1;

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function saveJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
      if (key === LIKED_KEY || key === PLAYLISTS_KEY || key === CLOUD_TRACKS_KEY) {
        window.AuraAuth?.scheduleAutoSync?.();
      }
    } catch (_) {}
  }

  window.AuraAppSync = {
    applyCloudLibrary({ playlists: cloudPlaylists, liked: cloudLiked, cloudTracks: syncedCloud }) {
      if (Array.isArray(cloudLiked)) {
        likedTracks = cloudLiked;
        localStorage.setItem(LIKED_KEY, JSON.stringify(likedTracks));
        updateLikedUI();
        updateLikeButtonState();
      }
      if (Array.isArray(cloudPlaylists) && cloudPlaylists.length) {
        playlists = cloudPlaylists;
        localStorage.setItem(PLAYLISTS_KEY, JSON.stringify(playlists));
        renderSidebarPlaylists();
      }
      if (Array.isArray(syncedCloud)) {
        const tempLocals = localTracks.filter((t) => t.source === "local");
        localTracks = [...syncedCloud, ...tempLocals];
        localStorage.setItem(CLOUD_TRACKS_KEY, JSON.stringify(syncedCloud));
        renderLocalTracks();
      }
    },
  };

  // Toast helper
  let toastTimer = null;
  window.showToast = (msg) => {
    const el = document.getElementById("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), 2600);
  };

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const s = Math.floor(sec);
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${r < 10 ? "0" : ""}${r}`;
  }

  function escHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ================= YOUTUBE IFRAME INIT =================
  const failedYtIdsByTrack = new Map();
  let ytFallbackInFlight = false;
  let consecutiveYtFailures = 0;

  async function handleYouTubePlaybackError(errCode) {
    if (!currentTrack || currentTrack.source !== "youtube") return;
    if (ytFallbackInFlight) return;

    const track = currentTrack;
    const trackKey = track.id || `${track.title}::${track.artist}`;
    let failedSet = failedYtIdsByTrack.get(trackKey);
    if (!failedSet) {
      failedSet = new Set();
      failedYtIdsByTrack.set(trackKey, failedSet);
    }
    if (track.videoId) failedSet.add(track.videoId);

    // Try up to 2 embeddable fallback versions of the SAME song before skipping
    if (failedSet.size <= 2) {
      ytFallbackInFlight = true;
      window.showToast("Video này bị chặn nhúng, đang tìm bản phát thay thế...");
      try {
        const params = new URLSearchParams({
          title: track.title || "",
          artist: track.artist || "",
          exclude: Array.from(failedSet).join(","),
        });
        const res = await fetch(`/api/yt-fallback?${params.toString()}`);
        const data = await res.json();
        ytFallbackInFlight = false;

        // Abort if user switched to another song while resolving
        if (!currentTrack || currentTrack.id !== track.id) return;

        if (data.found && data.track && data.track.videoId && !failedSet.has(data.track.videoId)) {
          track.videoId = data.track.videoId;
          // Persist replacement videoId in queue so replay works seamlessly
          const qItem = queue.find((q) => q.id === track.id);
          if (qItem) qItem.videoId = data.track.videoId;

          if (ytReady && ytPlayer) {
            ytPlayer.loadVideoById(track.videoId);
            if (muted) ytPlayer.mute();
            else ytPlayer.unMute();
            ytPlayer.playVideo();
            setTimeout(applyPlaybackSpeedAndFx, 300);
            setPlayingUI(true, false);
          }
          return;
        }
      } catch (_) {
        ytFallbackInFlight = false;
      }
    }

    consecutiveYtFailures += 1;
    if (consecutiveYtFailures >= 3 || queue.length <= 1) {
      window.showToast("Video YouTube này bị chặn nhúng và không tìm thấy bản thay thế.");
      setPlayingUI(false, false);
      return;
    }

    window.showToast("Video này bị chặn nhúng, tự chuyển bài tiếp theo...");
    playNext();
  }

  function initYouTubePlayer() {
    if (ytPlayer || !window.YT || !window.YT.Player) return;
    ytPlayer = new window.YT.Player("yt-player", {
      height: "100%",
      width: "100%",
      playerVars: {
        autoplay: 0,
        controls: 1,
        modestbranding: 1,
        playsinline: 1,
        rel: 0,
        origin: window.location.origin,
      },
      events: {
        onReady: () => {
          ytReady = true;
          ytPlayer.setVolume(volume);
          if (pendingYtTrack) {
            const t = pendingYtTrack;
            pendingYtTrack = null;
            playTrack(t, false);
          }
        },
        onStateChange: (e) => {
          if (!currentTrack || currentTrack.source !== "youtube") return;
          if (e.data === window.YT.PlayerState.PLAYING) {
            consecutiveYtFailures = 0;
            setPlayingUI(true, false);
            // Save GPU when MV box is hidden by requesting minimal video resolution (audio quality stays intact)
            const stage = document.getElementById("yt-stage-wrapper");
            if (stage?.classList.contains("collapsed")) {
              try { ytPlayer.setPlaybackQuality?.("small"); } catch (_) {}
            }
          } else if (e.data === window.YT.PlayerState.PAUSED) {
            setPlayingUI(false, false);
          } else if (e.data === window.YT.PlayerState.ENDED) {
            handleTrackEnded();
          }
        },
        onError: (e) => {
          handleYouTubePlaybackError(e?.data);
        },
      },
    });
  }

  window.onYouTubeIframeAPIReady = () => initYouTubePlayer();
  if (window.YT && window.YT.Player) initYouTubePlayer();

  // ================= HTML5 AUDIO EVENTS =================
  audioEl.volume = volume / 100;
  audioEl.addEventListener("play", () => setPlayingUI(true, true));
  audioEl.addEventListener("pause", () => {
    if (currentTrack && currentTrack.source !== "youtube") {
      setPlayingUI(false, true);
    }
  });
  audioEl.addEventListener("ended", () => {
    if (currentTrack && currentTrack.source !== "youtube") {
      handleTrackEnded();
    }
  });
  audioEl.addEventListener("error", () => {
    if (currentTrack && currentTrack.source !== "youtube") {
      window.showToast("Không thể phát nguồn âm thanh này.");
      setPlayingUI(false, true);
    }
  });

  // ================= CORE PLAYBACK =================
  function setPlayingUI(playing, isRealAudio) {
    isPlaying = playing;
    window.AuraVisualizer.setPlaybackState(playing, isRealAudio);

    const playBtn = document.getElementById("btn-play");
    playBtn.innerHTML = playing ? '<i data-lucide="pause"></i>' : '<i data-lucide="play"></i>';
    lucide.createIcons({ nodes: [playBtn] });

    const coverWrap = document.getElementById("player-cover-wrap");
    coverWrap.classList.toggle("spinning", playing);
    document.getElementById("zen-art-wrap")?.classList.toggle("spinning", playing);
    syncDiscordPresence(playing);
  }

  let currentAlbumData = null;
  let mobileAudioUnlocked = false;

  function unlockMobileMediaSync() {
    if (mobileAudioUnlocked) return;
    mobileAudioUnlocked = true;
    try {
      window.AuraVisualizer?.resumeAudioContext?.();
      if (ytReady && ytPlayer && typeof ytPlayer.unMute === "function") {
        ytPlayer.unMute();
      }
    } catch (_) {}
  }

  function updateMediaSession(track) {
    if (!("mediaSession" in navigator) || !track) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || "haeFM",
        artist: track.artist || "haeFM",
        album: "haeFM",
        artwork: track.cover ? [{ src: track.cover, sizes: "512x512", type: "image/jpeg" }] : [],
      });
      navigator.mediaSession.setActionHandler("play", () => togglePlayPause());
      navigator.mediaSession.setActionHandler("pause", () => togglePlayPause());
      navigator.mediaSession.setActionHandler("previoustrack", () => playPrev());
      navigator.mediaSession.setActionHandler("nexttrack", () => playNext());
    } catch (_) {}
  }

  async function preResolveTopTracks(tracks, count = 8) {
    const pending = (tracks || []).filter((tr) => tr.source === "itunes_pending").slice(0, count);
    for (const tr of pending) {
      if (tr.source !== "itunes_pending") continue;
      try {
        const res = await fetch(`/api/resolve?q=${encodeURIComponent(`${tr.title} ${tr.artist}`)}`);
        const data = await res.json();
        if (data.found && data.track && tr.source === "itunes_pending") {
          tr.source = "youtube";
          tr.videoId = data.track.videoId;
          tr.duration = tr.duration || data.track.duration;
          tr.durationText = tr.durationText || data.track.durationText;
        }
      } catch (_) {}
    }
  }

  async function playTrack(track, updateQueueFromList = null) {
    if (!track) return;

    // Synchronously unlock mobile audio/YouTube gesture BEFORE any async fetch (fixes iOS Safari 2-tap bug!)
    unlockMobileMediaSync();
    if (track.source === "itunes_pending" && ytReady && ytPlayer) {
      try {
        ytPlayer.mute();
        ytPlayer.playVideo();
      } catch (_) {}
    }

    // Resolve official iTunes album/chart track to full YouTube stream on demand
    if (track.source === "itunes_pending") {
      window.showToast?.(`Loading "${track.title}"...`);
      try {
        const res = await fetch(`/api/resolve?q=${encodeURIComponent(`${track.title} ${track.artist}`)}`);
        const data = await res.json();
        if (data.found && data.track) {
          track.source = "youtube";
          track.videoId = data.track.videoId;
          track.duration = track.duration || data.track.duration;
          track.durationText = track.durationText || data.track.durationText;
        } else {
          window.showToast?.("Could not find stream, skipping...");
          playNext();
          return;
        }
      } catch {
        window.showToast?.("Failed to load track.");
        return;
      }
    }

    if (Array.isArray(updateQueueFromList) && updateQueueFromList.length) {
      queue = [...updateQueueFromList];
      queueIndex = queue.findIndex((t) => t.id === track.id);
      if (queueIndex === -1) {
        queue.unshift(track);
        queueIndex = 0;
      }
    } else if (queueIndex === -1 || queue[queueIndex]?.id !== track.id) {
      const existing = queue.findIndex((t) => t.id === track.id);
      if (existing !== -1) queueIndex = existing;
      else {
        queue.push(track);
        queueIndex = queue.length - 1;
      }
    }

    currentTrack = track;
    ytFallbackInFlight = false;
    if (updateQueueFromList !== false) consecutiveYtFailures = 0;
    crossfadeTriggeredForId = null;
    recordTrackPlay(track);
    updateNowPlayingUI(track);
    updateMediaSession(track);
    window.AuraStudio.shiftMeshFromTrackSeed(track.title + track.artist);
    fetchLyricsForTrack(track);
    renderQueue();
    highlightPlayingTrack();

    if (track.source === "youtube") {
      destroyHls();
      audioEl.pause();
      if (!ytReady || !ytPlayer) {
        pendingYtTrack = track;
        initYouTubePlayer();
        return;
      }
      ytPlayer.loadVideoById(track.videoId);
      if (muted) ytPlayer.mute();
      else {
        ytPlayer.unMute();
        startFadeInIfCrossfade();
      }
      ytPlayer.playVideo();
      setTimeout(applyPlaybackSpeedAndFx, 300);
      setPlayingUI(true, false);
    } else {
      if (ytReady && ytPlayer && typeof ytPlayer.pauseVideo === "function") {
        ytPlayer.pauseVideo();
      }
      destroyHls();
      // IMPORTANT: On iOS, routing <audio> through Web Audio API AudioContext causes iOS to kill background audio when the screen locks!
      // Keep native AVFoundation audio pipeline untouched on iOS so Live FM, My Music, and Audius play seamlessly off-screen.
      if (!isIOS) {
        window.AuraVisualizer.connectAudioElement(audioEl);
        window.AuraVisualizer.resumeAudioContext();
      }
      startFadeInIfCrossfade();

      const isHls = track.source === "radio" && /\.m3u8(\?|$)/i.test(track.streamUrl || "");
      if (isHls && window.Hls && window.Hls.isSupported() && !audioEl.canPlayType("application/vnd.apple.mpegurl")) {
        hlsInstance = new window.Hls();
        hlsInstance.loadSource(track.streamUrl);
        hlsInstance.attachMedia(audioEl);
        hlsInstance.on(window.Hls.Events.MANIFEST_PARSED, () => {
          audioEl.play().catch(() => window.showToast?.("Tap Play to start Live FM."));
        });
        hlsInstance.on(window.Hls.Events.ERROR, (_ev, errData) => {
          if (errData?.fatal) {
            window.showToast?.("Station offline, try another station!");
            destroyHls();
          }
        });
      } else {
        audioEl.src = track.streamUrl;
        applyPlaybackSpeedAndFx();
        audioEl.play().catch(() => {
          window.showToast?.("Tap Play to start audio.");
        });
      }
      setPlayingUI(true, !isIOS && track.source !== "radio");
    }
  }

  function togglePlayPause() {
    if (!currentTrack) {
      if (homeTracks.length) playTrack(homeTracks[0], homeTracks);
      return;
    }
    if (currentTrack.source === "youtube") {
      if (!ytReady || !ytPlayer) return;
      if (isPlaying) ytPlayer.pauseVideo();
      else ytPlayer.playVideo();
    } else {
      window.AuraVisualizer.resumeAudioContext();
      if (audioEl.paused) audioEl.play();
      else audioEl.pause();
    }
  }

  function handleTrackEnded() {
    if (sleepStopAfterTrack) {
      sleepStopAfterTrack = false;
      updateSleepBadge();
      setPlayingUI(false, currentTrack?.source !== "youtube");
      window.showToast?.("Sleep Timer: Stopped after track 🌙");
      return;
    }
    if (repeatMode === "one") {
      seekToSeconds(0);
      if (currentTrack.source === "youtube") ytPlayer.playVideo();
      else audioEl.play();
      return;
    }
    playNext();
  }

  async function refillMyWaveIfNeeded() {
    if (!myWaveActive || queueIndex < queue.length - 2) return;
    try {
      const cat = ["trending", "new", "chill"][Math.floor(Math.random() * 3)];
      const res = await fetch(`/api/trending?region=${encodeURIComponent(homeRegion)}&category=${cat}`);
      const data = await res.json();
      const existingIds = new Set(queue.map((t) => t.id));
      const fresh = (data.tracks || []).filter((t) => !existingIds.has(t.id)).sort(() => Math.random() - 0.5).slice(0, 12);
      if (fresh.length) {
        queue.push(...fresh);
        renderQueue();
      }
    } catch (_) {}
  }

  function startMyWave() {
    const pool = [
      ...likedTracks,
      ...playlists.flatMap((p) => p.tracks || []),
      ...homeTracks,
    ];
    const seen = new Set();
    const unique = [];
    for (const tr of pool) {
      if (tr && !seen.has(tr.id)) {
        seen.add(tr.id);
        unique.push(tr);
      }
    }
    if (!unique.length) {
      window.showToast?.("Wait for tracks to load, then tap My Wave!");
      return;
    }
    const mixed = unique.sort(() => Math.random() - 0.5);
    myWaveActive = true;
    document.getElementById("btn-my-wave")?.classList.add("active");
    playTrack(mixed[0], mixed);
    window.showToast?.("🌊 My Wave started — endless personalized mix!");
  }

  function playNext() {
    if (!queue.length) return;
    if (shuffle && queue.length > 1) {
      let nextIdx = queueIndex;
      while (nextIdx === queueIndex) {
        nextIdx = Math.floor(Math.random() * queue.length);
      }
      queueIndex = nextIdx;
      playTrack(queue[queueIndex], false);
      return;
    }
    if (queueIndex + 1 < queue.length) {
      queueIndex += 1;
      playTrack(queue[queueIndex], false);
      refillMyWaveIfNeeded();
    } else if (repeatMode === "all") {
      queueIndex = 0;
      playTrack(queue[0], false);
    } else {
      setPlayingUI(false, currentTrack?.source !== "youtube");
    }
  }

  function playPrev() {
    if (!queue.length) return;
    if (getCurrentTime() > 4) {
      seekToSeconds(0);
      return;
    }
    if (queueIndex > 0) {
      queueIndex -= 1;
      playTrack(queue[queueIndex], false);
    } else {
      queueIndex = queue.length - 1;
      playTrack(queue[queueIndex], false);
    }
  }

  function getCurrentTime() {
    if (!currentTrack) return 0;
    if (currentTrack.source === "youtube") {
      return ytReady && ytPlayer?.getCurrentTime ? ytPlayer.getCurrentTime() : 0;
    }
    return audioEl.currentTime || 0;
  }

  function getDuration() {
    if (!currentTrack) return 0;
    if (currentTrack.source === "youtube") {
      const d = ytReady && ytPlayer?.getDuration ? ytPlayer.getDuration() : 0;
      return d || currentTrack.duration || 0;
    }
    return audioEl.duration || currentTrack.duration || 0;
  }

  function seekToSeconds(sec) {
    if (!currentTrack) return;
    if (currentTrack.source === "youtube") {
      if (ytReady && ytPlayer?.seekTo) ytPlayer.seekTo(sec, true);
    } else {
      audioEl.currentTime = sec;
    }
    if (isPlaying) setTimeout(() => syncDiscordPresence(true), 250);
  }

  function updateNowPlayingUI(track) {
    window.__haeHasActiveTrack = Boolean(track && track.cover);
    const cover = track.cover || getFallbackCover();
    document.getElementById("player-cover").src = cover;
    document.getElementById("player-title").textContent = track.title;
    document.getElementById("player-artist").textContent = track.artist;

    const badge = document.getElementById("player-source-badge");
    badge.classList.remove("hidden");
    badge.classList.toggle("live-badge", track.source === "radio");
    badge.textContent =
      track.source === "youtube"
        ? "YouTube"
        : track.source === "radio"
        ? "● LIVE FM"
        : track.source === "cloud"
        ? "☁️ Cloud"
        : track.source === "audius"
        ? "Audius • FFT"
        : "Local • FFT";

    // Zen / Flow mode metadata
    document.getElementById("zen-cover").src = cover;
    document.getElementById("zen-title").textContent = track.title;
    document.getElementById("zen-artist").textContent = track.artist;

    updateLikeButtonState();
  }

  // Progress, Crossfade, Listening Time & Synced Lyrics Tick Loop
  let statTickAcc = 0;
  setInterval(() => {
    if (!currentTrack) return;
    const cur = getCurrentTime();
    const dur = getDuration();

    if (isPlaying) {
      statTickAcc += 0.25;
      if (statTickAcc >= 5) {
        listeningStats.totalSeconds = (listeningStats.totalSeconds || 0) + 5;
        statTickAcc = 0;
        saveHistoryAndStats();
      }
    }

    // Smooth Crossfade near end of track
    if (
      crossfadeSec > 0 &&
      isPlaying &&
      !muted &&
      dur > crossfadeSec + 5 &&
      currentTrack.source !== "radio" &&
      repeatMode !== "one"
    ) {
      const remaining = dur - cur;
      if (remaining > 0 && remaining <= crossfadeSec) {
        const ratio = Math.max(0.08, remaining / crossfadeSec);
        setEffectiveVolume(volume * ratio);
        if (remaining <= 0.65 && crossfadeTriggeredForId !== currentTrack.id) {
          crossfadeTriggeredForId = currentTrack.id;
          handleTrackEnded();
          return;
        }
      }
    }

    if (!isSeeking && dur > 0) {
      const pct = Math.min(1, Math.max(0, cur / dur));
      document.getElementById("seek-slider").value = (pct * 100).toFixed(2);
      document.getElementById("time-current").textContent = formatTime(cur);
      document.getElementById("time-total").textContent = formatTime(dur);
      const ring = document.getElementById("vinyl-ring-fill");
      if (ring) {
        const circ = 816.81;
        ring.style.strokeDashoffset = (circ * (1 - pct)).toFixed(2);
      }
    }

    if (syncedLyrics.length) {
      let idx = -1;
      for (let i = 0; i < syncedLyrics.length; i++) {
        if (cur >= syncedLyrics[i].time) idx = i;
        else break;
      }
      if (idx !== activeLyricIdx) {
        activeLyricIdx = idx;
        updateActiveLyricUI(idx);
      }
    }
  }, 250);

  // ================= SYNCED LYRICS =================
  function parseLRC(lrcText) {
    const lines = [];
    const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)/;
    for (const raw of lrcText.split(/\r?\n/)) {
      const m = raw.match(regex);
      if (m) {
        const min = parseInt(m[1], 10);
        const sec = parseInt(m[2], 10);
        const ms = m[3] ? parseInt(m[3].padEnd(3, "0"), 10) : 0;
        const text = m[4].trim();
        if (text) lines.push({ time: min * 60 + sec + ms / 1000, text });
      }
    }
    return lines;
  }

  async function fetchLyricsForTrack(track) {
    syncedLyrics = [];
    plainLyrics = "";
    activeLyricIdx = -1;
    const container = document.getElementById("lyrics-container");
    const zenLine = document.getElementById("zen-lyric-line");
    zenLine.textContent = "";
    container.innerHTML = `<div class="empty-state"><p>Đang tìm lời bài hát cho "${escHtml(track.title)}"...</p></div>`;

    try {
      const res = await fetch(
        `/api/lyrics?track=${encodeURIComponent(track.title)}&artist=${encodeURIComponent(track.artist)}`
      );
      const data = await res.json();
      if (!currentTrack || currentTrack.id !== track.id) return;

      if (data.found && data.syncedLyrics) {
        syncedLyrics = parseLRC(data.syncedLyrics);
        renderLyrics();
      } else if (data.found && data.plainLyrics) {
        plainLyrics = data.plainLyrics;
        renderLyrics();
      } else {
        container.innerHTML = `<div class="empty-state"><i data-lucide="music"></i><p>Chưa tìm thấy lời bài hát đồng bộ cho bản này.</p></div>`;
        lucide.createIcons({ nodes: [container] });
      }
    } catch {
      container.innerHTML = `<div class="empty-state"><p>Không thể tải lời bài hát lúc này.</p></div>`;
    }
  }

  function renderLyrics() {
    const container = document.getElementById("lyrics-container");
    const flowList = document.getElementById("flow-lyrics-list");
    if (syncedLyrics.length) {
      container.innerHTML = syncedLyrics
        .map(
          (l, i) => `<div class="lyric-line" data-idx="${i}" data-time="${l.time}">${escHtml(l.text)}</div>`
        )
        .join("");
      container.querySelectorAll(".lyric-line").forEach((el) => {
        el.onclick = () => seekToSeconds(parseFloat(el.dataset.time));
      });
      if (flowList) {
        flowList.innerHTML = syncedLyrics
          .map(
            (l, i) => `<div class="flow-lyric-item" data-idx="${i}" data-time="${l.time}">${escHtml(l.text)}</div>`
          )
          .join("");
        flowList.querySelectorAll(".flow-lyric-item").forEach((el) => {
          el.onclick = () => seekToSeconds(parseFloat(el.dataset.time));
        });
      }
    } else if (plainLyrics) {
      const lines = plainLyrics.split(/\r?\n/);
      container.innerHTML = lines
        .map((line) => `<div class="lyric-line">${escHtml(line) || "&nbsp;"}</div>`)
        .join("");
      if (flowList) {
        flowList.innerHTML = lines
          .map((line) => `<div class="flow-lyric-item near">${escHtml(line) || "&nbsp;"}</div>`)
          .join("");
      }
    } else if (flowList) {
      flowList.innerHTML = `<div class="flow-lyric-empty">No synced lyrics found for this track yet.</div>`;
    }
  }

  function updateActiveLyricUI(idx) {
    const lines = document.querySelectorAll("#lyrics-container .lyric-line");
    lines.forEach((el, i) => el.classList.toggle("active", i === idx));
    const activeEl = lines[idx];
    if (activeEl) {
      activeEl.scrollIntoView({ behavior: "smooth", block: "center" });
      document.getElementById("zen-lyric-line").textContent = syncedLyrics[idx]?.text || "";
    }

    const flowItems = document.querySelectorAll("#flow-lyrics-list .flow-lyric-item");
    flowItems.forEach((el, i) => {
      el.classList.toggle("active", i === idx);
      el.classList.toggle("near", Math.abs(i - idx) === 1);
    });
    const activeFlow = flowItems[idx];
    if (activeFlow && document.body.classList.contains("zen-active")) {
      activeFlow.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  let homeRegion = "vn";
  let homeCategory = "trending";

  // ================= SEARCH & HOME DISCOVERY =================
  async function loadHomeVibe(region = homeRegion, category = homeCategory) {
    homeRegion = region;
    homeCategory = category;
    const listEl = document.getElementById("home-tracks-list");
    listEl.innerHTML = `<div class="status-banner">${escHtml(t("loading"))}</div>`;
    try {
      const res = await fetch(
        `/api/trending?region=${encodeURIComponent(region)}&category=${encodeURIComponent(category)}`
      );
      const data = await res.json();
      homeTracks = data.tracks || [];
      renderHomeList();
      preResolveTopTracks(homeTracks, 10);
    } catch {
      listEl.innerHTML = `<div class="status-banner">Could not connect to music server.</div>`;
    }
  }

  function renderHomeList() {
    renderTrackList("home-tracks-list", homeTracks, {
      ranked: true,
      emptyText: "Chưa có bài hát nào. Hãy thử tìm kiếm ở thanh phía trên!",
    });
  }

  const t = (key, vars) => (window.AuraI18n ? window.AuraI18n.t(key, vars) : key);

  function normalizeVi(str) {
    return String(str || "")
      .toLowerCase()
      .replace(/đ/g, "d")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function matchesArtistStrict(query, track) {
    const nq = normalizeVi(query);
    if (!nq) return true;
    const hay = normalizeVi(`${track.title} ${track.artist}`);
    const escaped = nq.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`).test(hay);
  }

  async function performSearch(query) {
    const q = query.trim();
    if (!q) return;
    lastSearchQuery = q;
    switchView("search");
    document.getElementById("search-title").textContent = t("search_results_for", { q });
    const statusEl = document.getElementById("search-status");
    const albumSec = document.getElementById("search-albums-section");
    albumSec.classList.add("hidden");
    statusEl.textContent = t("searching");
    statusEl.classList.remove("hidden");
    document.getElementById("search-results-list").innerHTML = "";

    try {
      const [trackRes, albumRes] = await Promise.all([
        fetch(`/api/search?q=${encodeURIComponent(q)}&source=${encodeURIComponent(searchSource)}`),
        fetch(`/api/albums?q=${encodeURIComponent(q)}`),
      ]);
      const trackData = await trackRes.json();
      const albumData = await albumRes.json();
      const rawTracks = trackData.tracks || [];
      const strictTracks = rawTracks.filter((tr) => matchesArtistStrict(q, tr));
      searchResults = strictTracks.length >= 3 ? strictTracks : rawTracks;
      const officialAlbums = albumData.albums || [];

      renderSearchAlbums(q, officialAlbums, strictTracks.length ? strictTracks : searchResults);

      if (!searchResults.length) {
        statusEl.textContent = t("no_results");
      } else {
        statusEl.classList.add("hidden");
        renderTrackList("search-results-list", searchResults);
      }
    } catch {
      statusEl.textContent = "Search failed. Please try again.";
    }
  }

  function renderSearchAlbums(query, officialAlbums, relatedTracks) {
    const sec = document.getElementById("search-albums-section");
    const row = document.getElementById("search-albums-row");
    const cards = [];

    if (relatedTracks.length) {
      cards.push({
        id: `automix_${Date.now()}`,
        title: t("best_of", { q: query }),
        artist: t("related_tracks", { n: relatedTracks.length }),
        cover: relatedTracks[0].cover || getFallbackCover(),
        year: t("auto_mix_tag"),
        isAutoMix: true,
        tracks: relatedTracks,
      });
    }

    officialAlbums.forEach((al) => cards.push(al));

    if (!cards.length) {
      sec.classList.add("hidden");
      return;
    }

    sec.classList.remove("hidden");
    row.innerHTML = cards
      .map(
        (al, idx) => `
      <div class="album-card ${al.isAutoMix ? "auto-mix" : ""}" data-album-idx="${idx}">
        <div class="album-card-cover">
          <img src="${escHtml(al.cover || getFallbackCover())}" alt="" loading="lazy" />
          <span class="album-card-tag">${al.isAutoMix ? escHtml(t("auto_mix_tag")) : al.year || "Album"}</span>
        </div>
        <div class="album-card-title" title="${escHtml(al.title)}">${escHtml(al.title)}</div>
        <div class="album-card-sub" title="${escHtml(al.artist)}">${escHtml(al.artist)}</div>
      </div>`
      )
      .join("");

    row.querySelectorAll(".album-card").forEach((el) => {
      el.onclick = () => openAlbumDetail(cards[Number(el.dataset.albumIdx)]);
    });
  }

  async function openAlbumDetail(album) {
    switchView("album");
    document.getElementById("album-view-cover").src = album.cover || getFallbackCover();
    document.getElementById("album-view-badge").textContent = album.isAutoMix
      ? t("auto_mix_badge")
      : `${t("official_album_badge")}${album.year ? ` • ${album.year}` : ""}`;
    document.getElementById("album-view-title").textContent = album.title;
    document.getElementById("album-view-subtitle").textContent = album.artist;

    const listEl = document.getElementById("album-tracks-list");

    if (album.isAutoMix) {
      currentAlbumData = album;
      renderTrackList("album-tracks-list", album.tracks || [], { ranked: true });
      return;
    }

    listEl.innerHTML = `<div class="status-banner">${escHtml(t("loading_album"))}</div>`;
    try {
      const res = await fetch(`/api/album?id=${encodeURIComponent(album.id)}`);
      const data = await res.json();
      currentAlbumData = { ...album, tracks: data.tracks || [] };
      if (!currentAlbumData.tracks.length) {
        listEl.innerHTML = `<div class="status-banner">${escHtml(t("album_empty"))}</div>`;
      } else {
        document.getElementById("album-view-subtitle").textContent = `${album.artist} • ${t("tracks_count", { n: currentAlbumData.tracks.length })}`;
        renderTrackList("album-tracks-list", currentAlbumData.tracks, { ranked: true });
      }
    } catch {
      listEl.innerHTML = `<div class="status-banner">${escHtml(t("album_empty"))}</div>`;
    }
  }

  function renderTrackList(containerId, tracks, opts = {}) {
    const el = document.getElementById(containerId);
    if (!tracks.length) {
      el.innerHTML = `<div class="empty-state"><i data-lucide="disc-3"></i><p>${
        opts.emptyText || "Danh sách đang trống."
      }</p></div>`;
      lucide.createIcons({ nodes: [el] });
      return;
    }

    el.innerHTML = tracks
      .map(
        (t, idx) => `
      <div class="track-row ${currentTrack?.id === t.id ? "playing" : ""}" data-id="${escHtml(t.id)}">
        ${opts.ranked ? `<div class="track-rank">${String(idx + 1).padStart(2, "0")}</div>` : ""}
        <img src="${escHtml(t.cover || getFallbackCover())}" alt="" loading="lazy" />
        <div class="track-row-meta">
          <div class="track-row-title">${escHtml(t.title)}</div>
          <div class="track-row-sub">
            <span class="artist-link" data-artist-name="${escHtml(t.artist)}">${escHtml(t.artist)}</span>
            <span class="source-badge ${t.source === "radio" ? "live-badge" : ""}">${
              t.source === "youtube"
                ? "YouTube"
                : t.source === "radio"
                ? "● LIVE FM"
                : t.source === "cloud"
                ? "Cloud"
                : t.source === "audius"
                ? "Audius • FFT"
                : t.source === "itunes_pending"
                ? "Top Chart"
                : "Local • FFT"
            }</span>
          </div>
        </div>
        <div class="track-row-dur">${escHtml(t.durationText || formatTime(t.duration))}</div>
        <div class="track-row-actions">
          <button type="button" class="icon-btn-sm btn-row-play-next" title="Phát tiếp theo / Play Next">
            <i data-lucide="list-start"></i>
          </button>
          <button type="button" class="icon-btn-sm btn-row-like ${isLiked(t.id) ? "active" : ""}" title="Yêu thích">
            <i data-lucide="heart"></i>
          </button>
          <button type="button" class="icon-btn-sm btn-row-add" title="Thêm vào playlist">
            <i data-lucide="list-plus"></i>
          </button>
          ${
            opts.removable
              ? `<button type="button" class="icon-btn-sm btn-row-remove" title="Gỡ khỏi playlist"><i data-lucide="x"></i></button>`
              : ""
          }
        </div>
      </div>`
      )
      .join("");
    lucide.createIcons({ nodes: [el] });

    el.querySelectorAll(".track-row").forEach((row, idx) => {
      const track = tracks[idx];
      const actionsBox = row.querySelector(".track-row-actions");
      if (actionsBox) {
        actionsBox.onclick = (e) => e.stopPropagation();
      }
      row.onclick = (e) => {
        if (e.target.closest("button, .track-row-actions")) return;
        const artLink = e.target.closest(".artist-link");
        if (artLink && artLink.dataset.artistName) {
          openArtistPage(artLink.dataset.artistName);
          return;
        }
        if (currentTrack && currentTrack.id === track.id) {
          if (!isPlaying) togglePlayPause();
          return;
        }
        playTrack(track, tracks);
      };
      row.querySelector(".btn-row-play-next")?.addEventListener("click", (e) => {
        e.stopPropagation();
        e.preventDefault();
        playTrackNext(track);
      });
      row.querySelector(".btn-row-like").onclick = (e) => {
        e.stopPropagation();
        e.preventDefault();
        toggleLike(track);
      };
      row.querySelector(".btn-row-add").onclick = (e) => {
        e.stopPropagation();
        e.preventDefault();
        openAddToPlaylistModal(track);
      };
      const rmBtn = row.querySelector(".btn-row-remove");
      if (rmBtn && opts.onRemove) {
        rmBtn.onclick = (e) => {
          e.stopPropagation();
          e.preventDefault();
          opts.onRemove(track.id);
        };
      }
    });
  }

  function highlightPlayingTrack() {
    document.querySelectorAll("[data-id]").forEach((node) => {
      node.classList.toggle("playing", Boolean(currentTrack && node.dataset.id === currentTrack.id));
    });
  }

  // ================= MY MUSIC (CLOUD + LOCAL MP3) =================
  function renderLocalTracks() {
    document.getElementById("local-count-badge").textContent = String(localTracks.length);
    renderTrackList("local-tracks-list", localTracks, {
      emptyText: "Upload MP3/M4A/WAV files here — they sync to your Cloud Account and play off-screen on iPhone!",
      removable: true,
      onRemove: (trackId) => {
        const target = localTracks.find((t) => t.id === trackId);
        if (target?.storagePath) {
          window.AuraAuth?.deleteAudioFromCloud?.(target.storagePath);
        }
        localTracks = localTracks.filter((t) => t.id !== trackId);
        saveJSON(CLOUD_TRACKS_KEY, localTracks.filter((t) => t.source === "cloud"));
        renderLocalTracks();
        window.showToast?.("Removed track from My Music.");
      },
    });
  }

  async function handleLocalFiles(fileList) {
    const files = Array.from(fileList || []).filter(
      (f) => f.type.startsWith("audio/") || /\.(mp3|wav|ogg|flac|m4a)$/i.test(f.name)
    );
    if (!files.length) return;

    window.showToast?.(`Adding ${files.length} track(s)...`);
    let uploadedCount = 0;

    for (const file of files) {
      const localUrl = URL.createObjectURL(file);
      const cleanName = file.name.replace(/\.[^/.]+$/, "");
      const trackObj = {
        id: `my_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        source: "local",
        title: cleanName,
        artist: "My Music",
        duration: 0,
        durationText: "MP3",
        cover: getFallbackCover(),
        streamUrl: localUrl,
      };
      localTracks.unshift(trackObj);
      renderLocalTracks();

      // Upload to Supabase Storage ("music" bucket) so it persists & plays off-screen on iPhone!
      if (window.AuraAuth?.uploadAudioToCloud) {
        const uploaded = await window.AuraAuth.uploadAudioToCloud(file);
        if (uploaded?.url) {
          trackObj.source = "cloud";
          trackObj.streamUrl = uploaded.url;
          trackObj.storagePath = uploaded.path;
          trackObj.artist = "My Cloud Music";
          trackObj.durationText = "Cloud";
          uploadedCount += 1;
          saveJSON(CLOUD_TRACKS_KEY, localTracks.filter((t) => t.source === "cloud"));
          renderLocalTracks();
        }
      }
    }

    if (uploadedCount > 0) {
      window.showToast?.(`Uploaded ${uploadedCount} track(s) to Cloud Music ✓ (Syncs to iPhone!)`);
    } else {
      window.showToast?.(`Added ${files.length} local track(s). Create 'music' bucket on Supabase to sync across devices.`);
    }
  }

  // ================= LIKED & PLAYLISTS =================
  function isLiked(id) {
    return likedTracks.some((t) => t.id === id);
  }

  function toggleLike(track) {
    if (!track) return;
    if (isLiked(track.id)) {
      likedTracks = likedTracks.filter((t) => t.id !== track.id);
      window.showToast("Đã bỏ khỏi Bài hát yêu thích");
    } else {
      likedTracks.unshift(track);
      window.showToast("Đã thêm vào Bài hát yêu thích");
    }
    saveJSON(LIKED_KEY, likedTracks);
    updateLikedUI();
    updateLikeButtonState();
  }

  function updateLikeButtonState() {
    const btn = document.getElementById("btn-like-current");
    btn.classList.toggle("active", Boolean(currentTrack && isLiked(currentTrack.id)));
    document.querySelectorAll(".track-row[data-id]").forEach((row) => {
      const heart = row.querySelector(".btn-row-like");
      if (heart) heart.classList.toggle("active", isLiked(row.dataset.id));
    });
  }

  function updateLikedUI() {
    document.getElementById("liked-count-badge").textContent = String(likedTracks.length);
    document.getElementById("liked-subtitle").textContent = `${likedTracks.length} saved tracks`;
    renderTrackList("liked-tracks-list", likedTracks, {
      emptyText: "Tap the heart icon on any song to save it here.",
    });
  }

  function renderSidebarPlaylists() {
    const list = document.getElementById("playlist-list");
    list.innerHTML = playlists
      .map(
        (pl) => `
      <button class="playlist-item ${activePlaylistId === pl.id ? "active" : ""}" data-pl-id="${escHtml(pl.id)}">
        <i data-lucide="list-music" style="width:16px;height:16px;flex-shrink:0"></i>
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(pl.name)}</span>
        <span class="badge-pill">${pl.tracks.length}</span>
      </button>`
      )
      .join("");
    lucide.createIcons({ nodes: [list] });

    list.querySelectorAll(".playlist-item").forEach((btn) => {
      btn.onclick = () => openPlaylistView(btn.dataset.plId);
    });
  }

  function openPlaylistView(plId) {
    activePlaylistId = plId;
    const pl = playlists.find((p) => p.id === plId);
    if (!pl) return;
    switchView("playlist");
    document.getElementById("playlist-view-title").textContent = pl.name;
    document.getElementById("playlist-view-subtitle").textContent = `${pl.tracks.length} bài hát`;
    renderTrackList("playlist-tracks-list", pl.tracks, {
      emptyText: "Playlist chưa có bài hát nào. Nhấn nút '+' trên bài hát để thêm vào!",
      removable: true,
      onRemove: (trackId) => {
        pl.tracks = pl.tracks.filter((t) => t.id !== trackId);
        saveJSON(PLAYLISTS_KEY, playlists);
        openPlaylistView(plId);
        renderSidebarPlaylists();
      },
    });
    renderSidebarPlaylists();
  }

  function openCreatePlaylistModal(trackToAdd = null) {
    const modal = document.getElementById("playlist-modal");
    const body = document.getElementById("modal-body");
    const isVi = window.AuraI18n?.getLang?.() === "vi";
    document.getElementById("modal-title").textContent = trackToAdd
      ? (isVi ? "Tạo Playlist mới & Thêm bài hát" : "Create New Playlist & Add Song")
      : (isVi ? "Tạo Playlist mới" : "Create New Playlist");

    body.innerHTML = `
      <p class="settings-desc" style="margin-bottom:10px">
        ${
          trackToAdd
            ? (isVi
                ? `Bạn chưa có playlist nào. Hãy đặt tên playlist mới để thêm "${escHtml(trackToAdd.title)}":`
                : `You don't have any playlists yet. Name your new playlist to add "${escHtml(trackToAdd.title)}":`)
            : (isVi ? "Đặt tên cho playlist cá nhân của bạn:" : "Give your new personal playlist a name:")
        }
      </p>
      <div class="studio-row">
        <input id="new-playlist-name-input" type="text" class="studio-input" placeholder="${
          isVi ? "Nhập tên playlist..." : "Enter playlist name..."
        }" />
        <button id="btn-confirm-create-pl" class="pill-btn accent-btn">
          ${trackToAdd ? (isVi ? "Tạo & Thêm" : "Create & Add") : (isVi ? "Tạo" : "Create")}
        </button>
      </div>
    `;

    const input = document.getElementById("new-playlist-name-input");
    const submit = () => {
      const name = (input?.value || "").trim();
      if (!name) {
        input?.focus();
        return;
      }
      const newPl = {
        id: `pl_${Date.now()}`,
        name,
        tracks: trackToAdd ? [trackToAdd] : [],
      };
      playlists.push(newPl);
      saveJSON(PLAYLISTS_KEY, playlists);
      renderSidebarPlaylists();
      modal.classList.add("hidden");
      window.showToast?.(
        trackToAdd
          ? (isVi ? `Đã tạo "${name}" & thêm bài hát ✓` : `Created "${name}" & added track ✓`)
          : (isVi ? `Đã tạo playlist "${name}" ✓` : `Created playlist "${name}" ✓`)
      );
    };

    document.getElementById("btn-confirm-create-pl").onclick = submit;
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") submit();
    });
    modal.classList.remove("hidden");
    setTimeout(() => input?.focus(), 50);
  }

  function openAddToPlaylistModal(track) {
    if (!track) return;
    if (!playlists.length) {
      openCreatePlaylistModal(track);
      return;
    }

    const modal = document.getElementById("playlist-modal");
    const body = document.getElementById("modal-body");
    const isVi = window.AuraI18n?.getLang?.() === "vi";
    document.getElementById("modal-title").textContent = isVi
      ? `Thêm "${track.title}" vào Playlist`
      : `Add "${track.title}" to Playlist`;

    body.innerHTML =
      playlists
        .map(
          (pl) => `
      <button class="playlist-item" style="width:100%;margin-bottom:6px;border:1px solid var(--border-glass)" data-pl="${escHtml(
        pl.id
      )}">
        <i data-lucide="list-music" style="width:16px;height:16px"></i>
        <span>${escHtml(pl.name)}</span>
        <span class="badge-pill">${pl.tracks.length}</span>
      </button>`
        )
        .join("") +
      `
      <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border-glass)">
        <div class="studio-row">
          <input id="quick-new-pl-input" type="text" class="studio-input" placeholder="${
            isVi ? "+ Tạo playlist mới & thêm luôn..." : "+ New playlist name..."
          }" />
          <button id="btn-quick-create-add" class="icon-btn-sm accent-fill" title="Create & Add">
            <i data-lucide="plus"></i>
          </button>
        </div>
      </div>`;
    lucide.createIcons({ nodes: [body] });

    body.querySelectorAll("[data-pl]").forEach((btn) => {
      btn.onclick = () => {
        const pl = playlists.find((p) => p.id === btn.dataset.pl);
        if (pl && !pl.tracks.some((t) => t.id === track.id)) {
          pl.tracks.push(track);
          saveJSON(PLAYLISTS_KEY, playlists);
          renderSidebarPlaylists();
          window.showToast?.(isVi ? `Đã thêm vào "${pl.name}" ✓` : `Added to "${pl.name}" ✓`);
        } else {
          window.showToast?.(isVi ? "Bài hát đã có trong playlist này." : "Track is already in this playlist.");
        }
        modal.classList.add("hidden");
      };
    });

    const quickInput = document.getElementById("quick-new-pl-input");
    const quickCreate = () => {
      const name = (quickInput?.value || "").trim();
      if (!name) return;
      playlists.push({ id: `pl_${Date.now()}`, name, tracks: [track] });
      saveJSON(PLAYLISTS_KEY, playlists);
      renderSidebarPlaylists();
      modal.classList.add("hidden");
      window.showToast?.(isVi ? `Đã tạo "${name}" & thêm bài hát ✓` : `Created "${name}" & added track ✓`);
    };
    document.getElementById("btn-quick-create-add").onclick = quickCreate;
    quickInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") quickCreate();
    });

    modal.classList.remove("hidden");
  }

  function renderQueue() {
    const el = document.getElementById("queue-list");
    if (!queue.length) {
      el.innerHTML = `<div class="empty-state"><p>Hàng chờ đang trống.</p></div>`;
      return;
    }
    el.innerHTML = queue
      .map(
        (t, i) => `
      <div class="track-row queue-drag-row ${i === queueIndex ? "playing" : ""}" draggable="true" style="grid-template-columns:16px 38px minmax(0,1fr)" data-q-idx="${i}">
        <span class="queue-grip" title="Drag to reorder">⋮⋮</span>
        <img src="${escHtml(t.cover || getFallbackCover())}" style="width:38px;height:38px" alt="" />
        <div class="track-row-meta">
          <div class="track-row-title" style="font-size:13px">${escHtml(t.title)}</div>
          <div class="track-row-sub">${escHtml(t.artist)}</div>
        </div>
      </div>`
      )
      .join("");

    let dragFromIdx = -1;
    el.querySelectorAll("[data-q-idx]").forEach((row) => {
      row.onclick = () => {
        const nextIdx = Number(row.dataset.qIdx);
        const target = queue[nextIdx];
        if (currentTrack && target && currentTrack.id === target.id) {
          if (!isPlaying) togglePlayPause();
          return;
        }
        queueIndex = nextIdx;
        playTrack(target, false);
      };
      row.addEventListener("dragstart", (e) => {
        dragFromIdx = Number(row.dataset.qIdx);
        row.classList.add("dragging");
        e.dataTransfer.effectAllowed = "move";
      });
      row.addEventListener("dragend", () => {
        row.classList.remove("dragging");
        el.querySelectorAll(".drag-over").forEach((r) => r.classList.remove("drag-over"));
      });
      row.addEventListener("dragover", (e) => {
        e.preventDefault();
        row.classList.add("drag-over");
      });
      row.addEventListener("dragleave", () => row.classList.remove("drag-over"));
      row.addEventListener("drop", (e) => {
        e.preventDefault();
        row.classList.remove("drag-over");
        const toIdx = Number(row.dataset.qIdx);
        if (dragFromIdx < 0 || toIdx < 0 || dragFromIdx === toIdx) return;
        const playingId = currentTrack?.id;
        const [moved] = queue.splice(dragFromIdx, 1);
        queue.splice(toIdx, 0, moved);
        if (playingId) {
          const newIdx = queue.findIndex((q) => q.id === playingId);
          if (newIdx !== -1) queueIndex = newIdx;
        }
        renderQueue();
      });
    });
  }

  function renderHistoryAndStatsView() {
    const isVi = (localStorage.getItem("haefm_lang") || "en") === "vi";
    const totalMins = Math.floor((listeningStats.totalSeconds || 0) / 60);
    const hrs = Math.floor(totalMins / 60);
    const mins = totalMins % 60;
    const timeStr = hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
    const elTime = document.getElementById("stat-total-time");
    const elPlays = document.getElementById("stat-total-plays");
    const elTopArt = document.getElementById("stat-top-artist");
    if (elTime) elTime.textContent = timeStr;
    if (elPlays) elPlays.textContent = String(listeningStats.playCount || 0);

    const topArtists = Object.entries(listeningStats.artists || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);
    if (elTopArt) elTopArt.textContent = topArtists[0]?.[0] || "—";

    const artistBox = document.getElementById("stats-top-artists");
    if (artistBox) {
      artistBox.innerHTML = topArtists.length
        ? topArtists
            .map(
              ([name, count]) =>
                `<button class="vibe-chip stat-artist-chip" data-artist-name="${escHtml(name)}">${escHtml(name)} <span style="opacity:0.65">(${count})</span></button>`
            )
            .join("")
        : `<span style="color:var(--text-muted);font-size:13px">${isVi ? "Hãy nghe vài bài hát để xem thống kê nghệ sĩ!" : "Play a few tracks to see your top artists!"}</span>`;
      artistBox.querySelectorAll(".stat-artist-chip").forEach((btn) => {
        btn.onclick = () => openArtistPage(btn.dataset.artistName);
      });
    }

    const topTracks = Object.values(listeningStats.tracks || {})
      .sort((a, b) => b.count - a.count)
      .slice(0, 10)
      .map((x) => x.track);
    renderTrackList("stats-top-tracks", topTracks, {
      ranked: true,
      emptyText: isVi ? "Chưa có thống kê bài hát nghe nhiều." : "No top tracks yet.",
    });

    renderTrackList("history-tracks-list", listeningHistory, {
      emptyText: isVi ? "Chưa có lịch sử nghe gần đây." : "No recently played tracks yet.",
    });
  }

  // ================= ARTIST PROFILE PAGE =================
  async function openArtistPage(rawArtist) {
    const cleanArtist = String(rawArtist || "").split(/,|&|feat\.|ft\.|x\s/i)[0].trim();
    if (!cleanArtist || cleanArtist.toLowerCase() === "my music" || cleanArtist.toLowerCase() === "my cloud music") return;
    switchView("artist");
    document.getElementById("artist-view-name").textContent = cleanArtist;
    document.getElementById("artist-view-sub").textContent = "Loading artist discography...";
    document.getElementById("artist-view-cover").src = getFallbackCover();
    document.getElementById("artist-albums-section").classList.add("hidden");
    document.getElementById("artist-tracks-list").innerHTML = `<div class="status-banner">${escHtml(t("loading"))}</div>`;

    try {
      const [trackRes, albumRes] = await Promise.all([
        fetch(`/api/search?q=${encodeURIComponent(cleanArtist)}&source=all`),
        fetch(`/api/albums?q=${encodeURIComponent(cleanArtist)}`),
      ]);
      const trackData = await trackRes.json();
      const albumData = await albumRes.json();
      const rawTracks = trackData.tracks || [];
      const strict = rawTracks.filter((tr) => matchesArtistStrict(cleanArtist, tr));
      currentArtistTracks = strict.length >= 2 ? strict : rawTracks;
      const albums = albumData.albums || [];

      const heroCover = albums[0]?.cover || currentArtistTracks[0]?.cover || getFallbackCover();
      document.getElementById("artist-view-cover").src = heroCover;
      document.getElementById("artist-view-sub").textContent = `${currentArtistTracks.length} tracks • ${albums.length} albums`;

      if (albums.length) {
        const sec = document.getElementById("artist-albums-section");
        const row = document.getElementById("artist-albums-row");
        sec.classList.remove("hidden");
        row.innerHTML = albums
          .map(
            (al, i) => `
          <div class="album-card" data-art-al="${i}">
            <div class="album-card-cover">
              <img src="${escHtml(al.cover || getFallbackCover())}" alt="" loading="lazy" />
              <span class="album-card-tag">${al.year || "Album"}</span>
            </div>
            <div class="album-card-title">${escHtml(al.title)}</div>
            <div class="album-card-sub">${escHtml(al.artist)}</div>
          </div>`
          )
          .join("");
        row.querySelectorAll("[data-art-al]").forEach((card) => {
          card.onclick = () => openAlbumDetail(albums[Number(card.dataset.artAl)]);
        });
      }

      renderTrackList("artist-tracks-list", currentArtistTracks, {
        ranked: true,
        emptyText: "No tracks found for this artist.",
      });
    } catch {
      document.getElementById("artist-tracks-list").innerHTML = `<div class="status-banner">Could not load artist profile.</div>`;
    }
  }

  // ================= SLEEP TIMER =================
  function updateSleepBadge() {
    const badge = document.getElementById("sleep-timer-badge");
    const btn = document.getElementById("btn-sleep-timer");
    if (!badge || !btn) return;
    if (sleepStopAfterTrack) {
      badge.textContent = "1";
      badge.classList.remove("hidden");
      btn.classList.add("active");
    } else if (sleepTimerEndAt > Date.now()) {
      const mins = Math.max(1, Math.ceil((sleepTimerEndAt - Date.now()) / 60000));
      badge.textContent = `${mins}m`;
      badge.classList.remove("hidden");
      btn.classList.add("active");
    } else {
      badge.classList.add("hidden");
      btn.classList.remove("active");
    }
  }

  function setSleepTimer(minutes) {
    clearInterval(sleepTimerInterval);
    sleepTimerEndAt = 0;
    sleepStopAfterTrack = false;
    if (minutes === "track") {
      sleepStopAfterTrack = true;
      window.showToast?.("Sleep Timer: Will stop after current track 🌙");
    } else if (Number(minutes) > 0) {
      sleepTimerEndAt = Date.now() + Number(minutes) * 60000;
      window.showToast?.(`Sleep Timer set for ${minutes} minutes 🌙`);
      sleepTimerInterval = setInterval(() => {
        if (Date.now() >= sleepTimerEndAt) {
          clearInterval(sleepTimerInterval);
          sleepTimerEndAt = 0;
          if (isPlaying) togglePlayPause();
          window.showToast?.("Sleep Timer ended — Goodnight 🌙");
        }
        updateSleepBadge();
      }, 5000);
    } else {
      window.showToast?.("Sleep Timer turned off.");
    }
    updateSleepBadge();
  }

  function openSleepTimerModal() {
    const modal = document.getElementById("playlist-modal");
    const body = document.getElementById("modal-body");
    document.getElementById("modal-title").textContent = "🌙 Sleep Timer";
    body.innerHTML = `
      <div class="chip-grid">
        <button data-st="15">15 min</button>
        <button data-st="30">30 min</button>
        <button data-st="45">45 min</button>
        <button data-st="60">60 min</button>
        <button data-st="track">End of track</button>
        <button data-st="0">Turn Off</button>
      </div>`;
    body.querySelectorAll("[data-st]").forEach((b) => {
      b.onclick = () => {
        setSleepTimer(b.dataset.st);
        modal.classList.add("hidden");
      };
    });
    modal.classList.remove("hidden");
  }

  // ================= LIVE FM 24/7 RADIO =================
  async function loadRadioStations(tag = "vn", query = "") {
    radioLoaded = true;
    const listEl = document.getElementById("radio-stations-list");
    if (!listEl) return;
    listEl.innerHTML = `<div class="status-banner">${escHtml(t("loading"))}</div>`;
    try {
      const url = query
        ? `/api/radio?q=${encodeURIComponent(query)}`
        : `/api/radio?tag=${encodeURIComponent(tag)}`;
      const res = await fetch(url);
      const data = await res.json();
      radioStations = data.stations || [];
      renderTrackList("radio-stations-list", radioStations, {
        emptyText: "No live radio stations found. Try another tag or keyword!",
      });
    } catch {
      listEl.innerHTML = `<div class="status-banner">Could not load Live FM stations right now.</div>`;
    }
  }

  // ================= NAVIGATION & PANELS =================
  function switchView(viewName) {
    document.querySelectorAll(".view").forEach((v) => v.classList.remove("active"));
    const target = document.getElementById(`view-${viewName}`);
    if (target) target.classList.add("active");
    if (viewName === "radio" && !radioLoaded) {
      loadRadioStations("vn");
    }
    if (viewName === "history") {
      renderHistoryAndStatsView();
    }

    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewName);
    });
    document.querySelectorAll(".mobile-nav-btn[data-mobile-view]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mobileView === viewName);
    });
    if (window.innerWidth <= 940) {
      document.getElementById("app-shell").classList.add("right-closed");
    }
    if (viewName !== "playlist") {
      activePlaylistId = null;
      renderSidebarPlaylists();
    }
  }

  function openRightPanel(tabName) {
    document.getElementById("app-shell").classList.remove("right-closed");
    document.querySelectorAll(".rp-tab").forEach((t) => {
      t.classList.toggle("active", t.dataset.panel === tabName);
    });
    document.querySelectorAll(".rp-content").forEach((p) => {
      p.classList.toggle("active", p.id === `panel-${tabName}`);
    });
  }

  // ================= WIRE ALL EVENTS =================
  function bindEvents() {
    // Mobile bottom navigation
    document.querySelectorAll(".mobile-nav-btn[data-mobile-view]").forEach((btn) => {
      btn.onclick = () => {
        switchView(btn.dataset.mobileView);
        if (btn.dataset.mobileView === "search") {
          document.getElementById("global-search-input")?.focus();
        }
      };
    });
    document.getElementById("btn-mobile-studio")?.addEventListener("click", () => {
      const shell = document.getElementById("app-shell");
      if (shell.classList.contains("right-closed")) openRightPanel("studio");
      else shell.classList.add("right-closed");
    });

    // Auto-close right Studio panel by default on mobile/tablet screens
    if (window.innerWidth <= 940) {
      document.getElementById("app-shell").classList.add("right-closed");
    }

    // My Wave, Artist Page, Sleep Timer, EQ, Connectivity Banner
    document.getElementById("btn-my-wave")?.addEventListener("click", startMyWave);
    document.getElementById("btn-artist-back")?.addEventListener("click", () => switchView("home"));
    document.getElementById("btn-artist-play-all")?.addEventListener("click", () => {
      if (currentArtistTracks.length) playTrack(currentArtistTracks[0], currentArtistTracks);
    });
    document.getElementById("player-artist")?.addEventListener("click", () => {
      if (currentTrack?.artist) openArtistPage(currentTrack.artist);
    });
    document.getElementById("player-artist")?.classList.add("artist-link");

    document.getElementById("btn-sleep-timer")?.addEventListener("click", openSleepTimerModal);

    // 5-Band Custom Audio EQ (Presets + Individual Sliders)
    const eqSaved = window.AuraVisualizer?.getEQPreset?.() || "flat";
    const eqSliders = document.querySelectorAll("#eq-5band-sliders input[data-eq-band]");
    function syncEqSlidersUI() {
      const bands = window.AuraVisualizer?.getEQBands?.() || [0, 0, 0, 0, 0];
      eqSliders.forEach((sl) => {
        const idx = Number(sl.dataset.eqBand);
        const val = bands[idx] || 0;
        sl.value = val;
        const lbl = document.getElementById(`eq-val-${idx}`);
        if (lbl) lbl.textContent = `${val > 0 ? "+" : ""}${Number(val).toFixed(1)} dB`;
      });
    }
    document.querySelectorAll("#eq-preset-selector button").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.eq === eqSaved);
      btn.onclick = () => {
        document.querySelectorAll("#eq-preset-selector button").forEach((b) => b.classList.toggle("active", b === btn));
        window.AuraVisualizer?.setEQPreset?.(btn.dataset.eq);
        syncEqSlidersUI();
        window.showToast?.(`Audio EQ: ${btn.textContent.trim()}`);
      };
    });
    eqSliders.forEach((sl) => {
      sl.addEventListener("input", () => {
        const idx = Number(sl.dataset.eqBand);
        const val = Number(sl.value);
        window.AuraVisualizer?.setEQBand?.(idx, val);
        document.querySelectorAll("#eq-preset-selector button").forEach((b) => b.classList.remove("active"));
        const lbl = document.getElementById(`eq-val-${idx}`);
        if (lbl) lbl.textContent = `${val > 0 ? "+" : ""}${val.toFixed(1)} dB`;
      });
    });
    syncEqSlidersUI();

    // Feature 2: Chill FX (Normal / Slowed+Reverb / Nightcore) & Playback Speed Slider
    const speedSlider = document.getElementById("speed-slider");
    const speedValEl = document.getElementById("speed-val");
    const reverbSlider = document.getElementById("reverb-slider");
    const reverbValEl = document.getElementById("reverb-val");
    function syncSpeedAndFxUI() {
      if (speedSlider) speedSlider.value = playbackSpeed;
      if (speedValEl) speedValEl.textContent = `${playbackSpeed.toFixed(2)}x`;
      const rev = window.AuraVisualizer?.getReverbAmount?.() || 0;
      if (reverbSlider) reverbSlider.value = Math.round(rev * 100);
      if (reverbValEl) reverbValEl.textContent = `${Math.round(rev * 100)}%`;
      document.querySelectorAll("#chill-fx-selector button").forEach((b) => {
        b.classList.toggle("active", b.dataset.fx === chillFxMode);
      });
    }
    document.querySelectorAll("#chill-fx-selector button").forEach((btn) => {
      btn.onclick = () => {
        chillFxMode = btn.dataset.fx || "normal";
        localStorage.setItem("haefm_chill_fx_v1", chillFxMode);
        if (chillFxMode === "slowed") {
          playbackSpeed = 0.85;
          window.AuraVisualizer?.setReverbAmount?.(0.45);
        } else if (chillFxMode === "nightcore") {
          playbackSpeed = 1.25;
          window.AuraVisualizer?.setReverbAmount?.(0.08);
        } else {
          playbackSpeed = 1.0;
          window.AuraVisualizer?.setReverbAmount?.(0);
        }
        localStorage.setItem("haefm_speed_v1", String(playbackSpeed));
        applyPlaybackSpeedAndFx();
        syncSpeedAndFxUI();
        window.showToast?.(`Chill FX: ${btn.textContent.trim()} ✓`);
      };
    });
    speedSlider?.addEventListener("input", () => {
      playbackSpeed = Number(speedSlider.value) || 1;
      localStorage.setItem("haefm_speed_v1", String(playbackSpeed));
      applyPlaybackSpeedAndFx();
      if (speedValEl) speedValEl.textContent = `${playbackSpeed.toFixed(2)}x`;
    });
    reverbSlider?.addEventListener("input", () => {
      const pct = Number(reverbSlider.value) || 0;
      window.AuraVisualizer?.setReverbAmount?.(pct / 100);
      if (reverbValEl) reverbValEl.textContent = `${pct}%`;
    });
    syncSpeedAndFxUI();

    // Feature 3: Smooth Crossfade Slider (0-10s)
    const cfSlider = document.getElementById("crossfade-slider");
    const cfValEl = document.getElementById("crossfade-val");
    if (cfSlider) {
      cfSlider.value = crossfadeSec;
      if (cfValEl) cfValEl.textContent = crossfadeSec > 0 ? `${crossfadeSec}s` : "Off";
      cfSlider.addEventListener("input", () => {
        crossfadeSec = Number(cfSlider.value) || 0;
        localStorage.setItem("haefm_crossfade_v1", String(crossfadeSec));
        if (cfValEl) cfValEl.textContent = crossfadeSec > 0 ? `${crossfadeSec}s` : "Off";
      });
    }

    // Feature 4: Clear Listening History button & initial badge
    const histBadge = document.getElementById("history-count-badge");
    if (histBadge) histBadge.textContent = String(listeningHistory.length);
    document.getElementById("btn-clear-history")?.addEventListener("click", () => {
      listeningHistory = [];
      listeningStats = { totalSeconds: 0, playCount: 0, tracks: {}, artists: {} };
      saveHistoryAndStats();
      if (histBadge) histBadge.textContent = "0";
      renderHistoryAndStatsView();
      window.showToast?.("Listening history cleared.");
    });

    const netBanner = document.getElementById("net-banner");
    window.addEventListener("offline", () => {
      if (!netBanner) return;
      netBanner.textContent = "No internet connection — Waiting to reconnect...";
      netBanner.classList.remove("hidden", "online");
    });
    window.addEventListener("online", () => {
      if (!netBanner) return;
      netBanner.textContent = "Back online ✓";
      netBanner.classList.add("online");
      netBanner.classList.remove("hidden");
      setTimeout(() => netBanner.classList.add("hidden"), 2800);
    });

    // Discord Rich Presence Application ID setting (Windows App)
    const discordInput = document.getElementById("discord-client-id-input");
    if (discordInput) discordInput.value = localStorage.getItem("haefm_discord_id_v1") || "";
    document.getElementById("btn-save-discord-id")?.addEventListener("click", () => {
      const val = (discordInput?.value || "").trim();
      localStorage.setItem("haefm_discord_id_v1", val);
      syncDiscordPresence(isPlaying || true, true);
    });

    // GPU Eco Mode toggle (Settings) — truly pauses live video decode & canvas animations to drop GPU to ~0-2%
    const ecoBtn = document.getElementById("btn-eco-mode-toggle");
    let ecoEnabled = localStorage.getItem("haefm_eco_mode_v1") === "1";
    function updateEcoBtnLabel() {
      if (!ecoBtn) return;
      ecoBtn.classList.toggle("accent-btn", ecoEnabled);
      ecoBtn.setAttribute("data-i18n", ecoEnabled ? "eco_on" : "eco_off");
      ecoBtn.textContent = window.AuraI18n?.t(ecoEnabled ? "eco_on" : "eco_off") || (ecoEnabled ? "Eco Mode: ON ✓" : "Eco Mode: OFF");
    }
    function applyEcoMode(on) {
      ecoEnabled = Boolean(on);
      localStorage.setItem("haefm_eco_mode_v1", ecoEnabled ? "1" : "0");
      document.body.classList.toggle("eco-mode", ecoEnabled);
      window.AuraEffects?.setEcoMode(ecoEnabled);
      window.AuraVisualizer?.setEcoMode(ecoEnabled);
      const bgVideo = document.getElementById("bg-video");
      if (ecoEnabled) {
        window.AuraEffects?.setActive(false);
        window.AuraVisualizer?.setActive(false);
        const effC = document.getElementById("effects-canvas");
        const visC = document.getElementById("visualizer-canvas");
        effC?.getContext("2d")?.clearRect(0, 0, effC.width, effC.height);
        visC?.getContext("2d")?.clearRect(0, 0, visC.width, visC.height);
        if (bgVideo) bgVideo.pause();
      } else {
        window.AuraEffects?.setActive(!document.hidden);
        window.AuraVisualizer?.setActive(!document.hidden);
        if (bgVideo && document.body.classList.contains("video-bg-active") && !document.hidden) {
          bgVideo.play().catch(() => {});
        }
      }
      updateEcoBtnLabel();
    }
    applyEcoMode(ecoEnabled);
    ecoBtn?.addEventListener("click", () => {
      applyEcoMode(!ecoEnabled);
      const isVi = (localStorage.getItem("haefm_lang") || "en") === "vi";
      window.showToast?.(ecoEnabled
        ? (isVi ? "Đã bật Tiết kiệm GPU (tạm dừng video nền & hiệu ứng) ✓" : "GPU Eco Mode enabled (live video & effects paused) ✓")
        : (isVi ? "Đã tắt Tiết kiệm GPU" : "GPU Eco Mode disabled"));
    });

    // Automatic & Manual App Update Checker (Windows Desktop App)
    async function checkForAppUpdate(manual = false) {
      const isLocalDesktop = ["127.0.0.1", "localhost"].includes(window.location.hostname);
      try {
        const res = await fetch(`/api/version${manual ? "?force=1" : ""}`);
        const info = await res.json();
        const verEl = document.getElementById("settings-app-version");
        const isVi = (localStorage.getItem("haefm_lang") || "en") === "vi";
        if (verEl && info.current) {
          verEl.textContent = isVi
            ? `Phiên bản hiện tại: v${info.current} (Mới nhất: v${info.latest || info.current})`
            : `Current version: v${info.current} (Latest: v${info.latest || info.current})`;
        }
        if (info.hasUpdate && (isLocalDesktop || manual)) {
          const banner = document.getElementById("update-banner");
          const titleEl = document.getElementById("update-banner-title");
          const subEl = document.getElementById("update-banner-sub");
          const nowBtn = document.getElementById("btn-update-now");
          if (titleEl) {
            titleEl.textContent = isVi
              ? `✨ Đã có bản cập nhật mới haeFM v${info.latest}!`
              : `✨ haeFM v${info.latest} update is available!`;
          }
          if (subEl) {
            subEl.textContent = isVi
              ? `Bạn đang dùng bản cũ v${info.current}. Tải bản mới để nhận tối ưu & tính năng mới nhất.`
              : `You're on v${info.current}. Download the latest version for new features & fixes.`;
          }
          if (nowBtn) nowBtn.textContent = isVi ? "Cập nhật ngay" : "Update Now";
          banner?.classList.remove("hidden");
          if (window.lucide) lucide.createIcons();
        } else if (manual) {
          window.showToast?.(isVi
            ? `Bạn đang dùng phiên bản mới nhất (v${info.current}) ✓`
            : `You're already on the latest version (v${info.current}) ✓`);
        }
      } catch (_) {
        if (manual) window.showToast?.("Could not check for updates right now.");
      }
    }

    document.getElementById("btn-update-now")?.addEventListener("click", async () => {
      const isVi = (localStorage.getItem("haefm_lang") || "en") === "vi";
      const isLocalDesktop = ["127.0.0.1", "localhost"].includes(window.location.hostname);
      if (isLocalDesktop) {
        try {
          await fetch("/api/open-update", { method: "POST" });
          window.showToast?.(isVi
            ? "Đang mở trình duyệt tải bản mới... Tải xong hãy tắt app cũ và mở file mới!"
            : "Downloading latest update in your browser... Close this app and run the new .exe!");
        } catch (_) {
          window.open("/download/windows", "_blank");
        }
      } else {
        window.open("/download/windows", "_blank");
      }
      document.getElementById("update-banner")?.classList.add("hidden");
    });

    document.getElementById("btn-update-dismiss")?.addEventListener("click", () => {
      document.getElementById("update-banner")?.classList.add("hidden");
    });

    document.getElementById("btn-check-updates")?.addEventListener("click", () => {
      checkForAppUpdate(true);
    });

    // Auto-check 2.5s after launch & every 2 hours on desktop app
    setTimeout(() => checkForAppUpdate(false), 2500);
    setInterval(() => checkForAppUpdate(false), 2 * 60 * 60 * 1000);

    // Live FM Radio chips & search
    document.querySelectorAll("#radio-tag-chips .vibe-chip").forEach((chip) => {
      chip.onclick = () => {
        document.querySelectorAll("#radio-tag-chips .vibe-chip").forEach((c) => c.classList.toggle("active", c === chip));
        loadRadioStations(chip.dataset.radioTag, "");
      };
    });
    const radioInput = document.getElementById("radio-search-input");
    const radioBtn = document.getElementById("btn-radio-search");
    if (radioBtn && radioInput) {
      radioBtn.onclick = () => loadRadioStations("", radioInput.value.trim());
      radioInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") loadRadioStations("", radioInput.value.trim());
      });
    }

    // Sidebar nav
    document.querySelectorAll(".nav-item").forEach((btn) => {
      btn.onclick = () => switchView(btn.dataset.view);
    });

    // Global Search
    const searchInput = document.getElementById("global-search-input");
    const clearBtn = document.getElementById("btn-clear-search");
    searchInput.addEventListener("input", () => {
      clearBtn.classList.toggle("hidden", !searchInput.value);
    });
    searchInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") performSearch(searchInput.value);
    });
    clearBtn.onclick = () => {
      searchInput.value = "";
      clearBtn.classList.add("hidden");
      searchInput.focus();
    };

    // Source tabs in Search view
    document.querySelectorAll(".source-tab").forEach((tab) => {
      tab.onclick = () => {
        searchSource = tab.dataset.source;
        document.querySelectorAll(".source-tab").forEach((t) => t.classList.toggle("active", t === tab));
        if (lastSearchQuery) performSearch(lastSearchQuery);
      };
    });

    // Home Region switch (Nhạc Việt / Nhạc Ngoại) & Category chips
    document.querySelectorAll("#home-region-switch .region-btn").forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll("#home-region-switch .region-btn").forEach((b) => b.classList.toggle("active", b === btn));
        loadHomeVibe(btn.dataset.region, homeCategory);
      };
    });
    document.querySelectorAll("#home-category-chips .vibe-chip").forEach((chip) => {
      chip.onclick = () => {
        document.querySelectorAll("#home-category-chips .vibe-chip").forEach((c) => c.classList.toggle("active", c === chip));
        loadHomeVibe(homeRegion, chip.dataset.category);
      };
    });

    // Local music upload & dropzone
    document.getElementById("local-file-input").addEventListener("change", (e) => {
      handleLocalFiles(e.target.files);
      e.target.value = "";
    });
    const dz = document.getElementById("local-dropzone");
    dz.addEventListener("dragover", (e) => {
      e.preventDefault();
      dz.classList.add("dragover");
    });
    dz.addEventListener("dragleave", () => dz.classList.remove("dragover"));
    dz.addEventListener("drop", (e) => {
      e.preventDefault();
      dz.classList.remove("dragover");
      handleLocalFiles(e.dataTransfer.files);
    });

    // Universal Import Playlist / Single Track Modal (Spotify, YouTube, SoundCloud, Apple Music, Text/M3U/CSV)
    const importModal = document.getElementById("import-playlist-modal");
    const importUrlInput = document.getElementById("import-url-input");
    const importTextArea = document.getElementById("import-text-area");
    const importFileInput = document.getElementById("import-file-input");
    const importDestNewName = document.getElementById("import-dest-new-name");
    const importDestSelect = document.getElementById("import-dest-select");
    const importSubmitBtn = document.getElementById("btn-import-submit");
    let activeImportTab = "url";
    let activeImportDest = "new";

    function refreshImportPlaylistSelect() {
      if (!importDestSelect) return;
      const isVi = (localStorage.getItem("haefm_lang") || "en") === "vi";
      if (!playlists.length) {
        importDestSelect.innerHTML = `<option value="">${isVi ? "(Chưa có playlist nào)" : "(No playlists yet)"}</option>`;
        return;
      }
      importDestSelect.innerHTML = playlists
        .map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)} (${p.tracks.length})</option>`)
        .join("");
    }

    function openImportModal() {
      if (!importModal) return;
      refreshImportPlaylistSelect();
      importModal.classList.remove("hidden");
      if (activeImportTab === "url") importUrlInput?.focus();
      else importTextArea?.focus();
      window.lucide?.createIcons();
    }

    function closeImportModal() {
      importModal?.classList.add("hidden");
    }

    document.getElementById("btn-import-spotify")?.addEventListener("click", openImportModal);
    document.getElementById("btn-local-import")?.addEventListener("click", openImportModal);
    document.getElementById("btn-import-close")?.addEventListener("click", closeImportModal);
    document.getElementById("btn-import-cancel")?.addEventListener("click", closeImportModal);
    importModal?.addEventListener("click", (e) => {
      if (e.target === importModal) closeImportModal();
    });

    document.querySelectorAll("[data-import-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeImportTab = btn.dataset.importTab || "url";
        document.querySelectorAll("[data-import-tab]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        document.getElementById("import-pane-url")?.classList.toggle("hidden", activeImportTab !== "url");
        document.getElementById("import-pane-text")?.classList.toggle("hidden", activeImportTab !== "text");
      });
    });

    document.querySelectorAll("[data-import-dest]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeImportDest = btn.dataset.importDest || "new";
        document.querySelectorAll("[data-import-dest]").forEach((b) =>
          b.classList.toggle("active", b === btn)
        );
        importDestNewName?.classList.toggle("hidden", activeImportDest !== "new");
        importDestSelect?.classList.toggle("hidden", activeImportDest !== "existing");
        if (activeImportDest === "existing") refreshImportPlaylistSelect();
      });
    });

    importFileInput?.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (importTextArea) importTextArea.value = String(reader.result || "");
        if (importDestNewName && !importDestNewName.value.trim()) {
          importDestNewName.value = file.name.replace(/\.[^.]+$/, "");
        }
      };
      reader.readAsText(file, "utf-8");
      e.target.value = "";
    });

    importSubmitBtn?.addEventListener("click", async () => {
      const isVi = (localStorage.getItem("haefm_lang") || "en") === "vi";
      const customName = (importDestNewName?.value || "").trim();
      const payload =
        activeImportTab === "url"
          ? { url: (importUrlInput?.value || "").trim(), name: customName }
          : { text: (importTextArea?.value || "").trim(), name: customName };

      if (activeImportTab === "url" && !payload.url) {
        window.showToast?.(isVi ? "Vui lòng dán link playlist hoặc bài hát!" : "Please paste a playlist or track URL!");
        return;
      }
      if (activeImportTab === "text" && !payload.text) {
        window.showToast?.(isVi ? "Vui lòng dán danh sách bài hát!" : "Please paste a tracklist!");
        return;
      }
      if (activeImportDest === "existing" && (!playlists.length || !importDestSelect?.value)) {
        window.showToast?.(isVi ? "Chưa có playlist nào để thêm vào. Hãy chọn Tạo Playlist mới!" : "No existing playlist selected. Choose Create New Playlist!");
        return;
      }

      const prevHtml = importSubmitBtn.innerHTML;
      importSubmitBtn.disabled = true;
      importSubmitBtn.textContent = isVi ? "Đang nhập..." : "Importing...";

      try {
        const res = await fetch("/api/import-playlist", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!data.found || !data.tracks?.length) {
          window.showToast?.(
            data.error ||
              (isVi
                ? "Không đọc được link này. Hãy chắc chắn link đang ở chế độ Công khai (Public)!"
                : "Could not read URL. Make sure it's a public playlist or track!")
          );
          return;
        }

        let targetPl = null;
        let addedCount = data.tracks.length;

        if (activeImportDest === "existing") {
          targetPl = playlists.find((p) => p.id === importDestSelect.value);
          if (targetPl) {
            const existingKeys = new Set(
              targetPl.tracks.map((t) => `${(t.title || "").toLowerCase()}::${(t.artist || "").toLowerCase()}`)
            );
            const fresh = data.tracks.filter((t) => {
              const k = `${(t.title || "").toLowerCase()}::${(t.artist || "").toLowerCase()}`;
              if (existingKeys.has(k)) return false;
              existingKeys.add(k);
              return true;
            });
            targetPl.tracks.push(...fresh);
            addedCount = fresh.length;
          }
        }

        if (!targetPl) {
          targetPl = {
            id: `pl_imp_${Date.now()}`,
            name: customName || data.title || "Imported Playlist",
            tracks: data.tracks,
          };
          playlists.unshift(targetPl);
        }

        saveJSON(PLAYLISTS_KEY, playlists);
        renderSidebarPlaylists();
        closeImportModal();
        if (importUrlInput) importUrlInput.value = "";
        if (importTextArea) importTextArea.value = "";
        if (importDestNewName) importDestNewName.value = "";
        openPlaylistView(targetPl.id);
        const pendingTracks = data.tracks.filter((t) => t.source === "itunes_pending");
        if (pendingTracks.length) preResolveTopTracks(pendingTracks, 6);
        window.showToast?.(
          activeImportDest === "existing"
            ? (isVi ? `Đã thêm ${addedCount} bài vào "${targetPl.name}" ✓` : `Added ${addedCount} tracks to "${targetPl.name}" ✓`)
            : (isVi ? `Đã tạo "${targetPl.name}" (${addedCount} bài) ✓` : `Created "${targetPl.name}" (${addedCount} tracks) ✓`)
        );
      } catch {
        window.showToast?.(isVi ? "Nhập thất bại." : "Failed to import.");
      } finally {
        importSubmitBtn.disabled = false;
        importSubmitBtn.innerHTML = prevHtml;
        window.lucide?.createIcons();
      }
    });

    // Shuffle All Playlists
    document.getElementById("btn-shuffle-all-playlists")?.addEventListener("click", () => {
      const isVi = (localStorage.getItem("haefm_lang") || "en") === "vi";
      const seen = new Set();
      const combined = [];
      let plCount = 0;
      playlists.forEach((pl) => {
        if (pl.tracks && pl.tracks.length) plCount++;
        (pl.tracks || []).forEach((t) => {
          const key = t.videoId || `${(t.title || "").toLowerCase()}::${(t.artist || "").toLowerCase()}`;
          if (!seen.has(key)) {
            seen.add(key);
            combined.push(t);
          }
        });
      });
      if (!combined.length) {
        window.showToast?.(isVi ? "Chưa có bài hát nào trong các playlist!" : "No tracks in your playlists yet!");
        return;
      }
      for (let i = combined.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [combined[i], combined[j]] = [combined[j], combined[i]];
      }
      myWaveActive = false;
      shuffle = true;
      document.getElementById("btn-shuffle")?.classList.add("active");
      playTrack(combined[0], combined);
      window.showToast?.(
        isVi
          ? `Đang phát trộn ${combined.length} bài từ ${plCount} playlist 🔀`
          : `Shuffling ${combined.length} tracks from ${plCount} playlists 🔀`
      );
    });

    // Click Vinyl Disc in Flow Mode to Play/Pause
    document.getElementById("vinyl-stage")?.addEventListener("click", () => togglePlayPause());

    // New Playlist & Delete Playlist
    document.getElementById("btn-new-playlist").onclick = () => {
      openCreatePlaylistModal(null);
    };

    document.getElementById("btn-delete-playlist").onclick = () => {
      if (!activePlaylistId) return;
      playlists = playlists.filter((p) => p.id !== activePlaylistId);
      saveJSON(PLAYLISTS_KEY, playlists);
      renderSidebarPlaylists();
      switchView("home");
      window.showToast("Đã xóa playlist.");
    };

    // Right panel controls
    document.querySelectorAll(".rp-tab").forEach((tab) => {
      tab.onclick = () => openRightPanel(tab.dataset.panel);
    });
    document.getElementById("btn-close-right-panel").onclick = () => {
      document.getElementById("app-shell").classList.add("right-closed");
    };
    document.getElementById("btn-open-studio").onclick = () => openRightPanel("studio");
    document.getElementById("btn-quick-lyrics").onclick = () => openRightPanel("lyrics");
    document.getElementById("btn-quick-queue").onclick = () => openRightPanel("queue");
    document.getElementById("btn-clear-queue").onclick = () => {
      queue = currentTrack ? [currentTrack] : [];
      queueIndex = currentTrack ? 0 : -1;
      renderQueue();
    };

    // Zen / Flow mode + Split Lyrics toggle
    const toggleZen = (enable) => {
      document.body.classList.toggle("zen-active", enable);
      document.getElementById("zen-overlay").classList.toggle("hidden", !enable);
    };
    document.getElementById("btn-zen-mode").onclick = () => toggleZen(true);
    document.getElementById("btn-exit-zen").onclick = () => toggleZen(false);
    document.getElementById("btn-toggle-flow-lyrics")?.addEventListener("click", (e) => {
      const layout = document.getElementById("zen-split-layout");
      const hidden = layout.classList.toggle("lyrics-hidden");
      e.currentTarget.classList.toggle("active", !hidden);
    });

    // Global Keyboard Shortcuts (Space, Arrows, M, F, L, /, Esc)
    document.addEventListener("keydown", (e) => {
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";

      if (e.key === "Escape") {
        if (document.body.classList.contains("zen-active")) toggleZen(false);
        document.getElementById("playlist-modal")?.classList.add("hidden");
        document.getElementById("auth-modal")?.classList.add("hidden");
        return;
      }
      if (typing) return;

      if (e.code === "Space") {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        seekToSeconds(Math.min(getDuration(), getCurrentTime() + 5));
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        seekToSeconds(Math.max(0, getCurrentTime() - 5));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        volume = Math.min(100, volume + 5);
        muted = false;
        document.getElementById("volume-slider").value = volume;
        audioEl.volume = volume / 100;
        if (ytReady && ytPlayer?.setVolume) { ytPlayer.unMute(); ytPlayer.setVolume(volume); }
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        volume = Math.max(0, volume - 5);
        document.getElementById("volume-slider").value = volume;
        audioEl.volume = volume / 100;
        if (ytReady && ytPlayer?.setVolume) ytPlayer.setVolume(volume);
      } else if (e.key.toLowerCase() === "m") {
        document.getElementById("btn-mute")?.click();
      } else if (e.key.toLowerCase() === "f") {
        toggleZen(!document.body.classList.contains("zen-active"));
      } else if (e.key.toLowerCase() === "l") {
        if (document.body.classList.contains("zen-active")) {
          document.getElementById("btn-toggle-flow-lyrics")?.click();
        } else {
          openRightPanel("lyrics");
        }
      } else if (e.key === "/") {
        e.preventDefault();
        document.getElementById("global-search-input")?.focus();
      }
    });

    // Share current track link (?play_title=...&play_artist=...&play_yt=...)
    document.getElementById("btn-share-current")?.addEventListener("click", () => {
      if (!currentTrack) {
        window.showToast?.("Play a song first to share it!");
        return;
      }
      const u = new URL(window.location.origin + window.location.pathname);
      u.searchParams.set("play_title", currentTrack.title);
      u.searchParams.set("play_artist", currentTrack.artist || "");
      if (currentTrack.videoId) u.searchParams.set("play_yt", currentTrack.videoId);
      if (currentTrack.cover && !currentTrack.cover.startsWith("data:")) {
        u.searchParams.set("play_cover", currentTrack.cover);
      }
      navigator.clipboard?.writeText(u.toString()).then(() => {
        window.showToast?.("Copied shareable song link ✓");
      }).catch(() => {
        prompt("Copy this link to share:", u.toString());
      });
    });

    // Floating Always-on-Top Mini Player (Document Picture-in-Picture API on Chrome/Edge)
    let pipWindow = null;
    document.getElementById("btn-mini-pip")?.addEventListener("click", async () => {
      if (!("documentPictureInPicture" in window)) {
        window.showToast?.("Floating Mini Player requires Chrome or Edge desktop!");
        return;
      }
      if (pipWindow && !pipWindow.closed) {
        pipWindow.close();
        pipWindow = null;
        return;
      }
      try {
        pipWindow = await window.documentPictureInPicture.requestWindow({ width: 350, height: 136 });
        const doc = pipWindow.document;
        doc.head.innerHTML = `<title>haeFM Mini</title><style>
          body{margin:0;padding:14px;background:#0c0f18;color:#f8fafc;font-family:system-ui,sans-serif;display:flex;align-items:center;gap:12px;height:100vh;box-sizing:border-box;user-select:none}
          img{width:64px;height:64px;border-radius:12px;object-fit:cover;flex-shrink:0}
          .meta{min-width:0;flex:1}
          .t{font-size:13.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
          .a{font-size:11.5px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin:2px 0 8px}
          .btns{display:flex;gap:8px;align-items:center}
          button{border:none;border-radius:999px;background:rgba(255,255,255,0.12);color:#fff;padding:6px 11px;cursor:pointer;font-weight:700;font-size:12px}
          button.primary{background:${getComputedStyle(document.documentElement).getPropertyValue("--accent").trim() || "#f8fafc"};color:#05130a}
        </style>`;
        doc.body.innerHTML = `
          <img id="p-img" src="${escHtml(currentTrack?.cover || getFallbackCover())}" />
          <div class="meta">
            <div class="t" id="p-title">${escHtml(currentTrack?.title || "haeFM Mini")}</div>
            <div class="a" id="p-artist">${escHtml(currentTrack?.artist || "Ready to play")}</div>
            <div class="btns">
              <button id="p-prev">⏮</button>
              <button id="p-play" class="primary">${isPlaying ? "⏸ Pause" : "▶ Play"}</button>
              <button id="p-next">⏭</button>
            </div>
          </div>`;
        doc.getElementById("p-prev").onclick = () => playPrev();
        doc.getElementById("p-play").onclick = () => togglePlayPause();
        doc.getElementById("p-next").onclick = () => playNext();

        const syncPip = setInterval(() => {
          if (!pipWindow || pipWindow.closed) { clearInterval(syncPip); return; }
          doc.getElementById("p-title").textContent = currentTrack?.title || "haeFM Mini";
          doc.getElementById("p-artist").textContent = currentTrack?.artist || "";
          doc.getElementById("p-img").src = currentTrack?.cover || getFallbackCover();
          doc.getElementById("p-play").textContent = isPlaying ? "⏸ Pause" : "▶ Play";
        }, 500);
      } catch {
        window.showToast?.("Could not open Floating Mini Player.");
      }
    });

    // Toggle YouTube MV video box
    const toggleMv = () => {
      const stage = document.getElementById("yt-stage-wrapper");
      stage.classList.toggle("collapsed");
      const expanded = !stage.classList.contains("collapsed");
      document.getElementById("btn-toggle-mv").classList.toggle("active", expanded);
      if (ytReady && ytPlayer?.setPlaybackQuality) {
        try { ytPlayer.setPlaybackQuality(expanded ? "hd720" : "small"); } catch (_) {}
      }
    };
    document.getElementById("btn-toggle-mv").onclick = toggleMv;
    document.getElementById("btn-toggle-mv-size").onclick = toggleMv;

    // Player Controls
    document.getElementById("btn-play").onclick = togglePlayPause;
    document.getElementById("btn-next").onclick = playNext;
    document.getElementById("btn-prev").onclick = playPrev;
    document.getElementById("btn-like-current").onclick = (e) => {
      e.stopPropagation();
      toggleLike(currentTrack);
    };
    document.getElementById("btn-add-to-playlist").onclick = (e) => {
      e.stopPropagation();
      openAddToPlaylistModal(currentTrack);
    };

    document.getElementById("btn-shuffle").onclick = (e) => {
      shuffle = !shuffle;
      e.currentTarget.classList.toggle("active", shuffle);
      window.showToast(shuffle ? "Đã bật phát ngẫu nhiên" : "Đã tắt phát ngẫu nhiên");
    };

    document.getElementById("btn-repeat").onclick = (e) => {
      repeatMode = repeatMode === "off" ? "all" : repeatMode === "all" ? "one" : "off";
      e.currentTarget.classList.toggle("active", repeatMode !== "off");
      const labels = { off: "Tắt lặp lại", all: "Lặp lại danh sách", one: "Lặp lại 1 bài" };
      window.showToast(labels[repeatMode]);
    };

    // Seek bar
    const seekSlider = document.getElementById("seek-slider");
    seekSlider.addEventListener("input", () => {
      isSeeking = true;
      const dur = getDuration();
      if (dur > 0) {
        document.getElementById("time-current").textContent = formatTime((seekSlider.value / 100) * dur);
      }
    });
    seekSlider.addEventListener("change", () => {
      const dur = getDuration();
      if (dur > 0) seekToSeconds((seekSlider.value / 100) * dur);
      isSeeking = false;
    });

    // Volume
    const volSlider = document.getElementById("volume-slider");
    const applyVolume = () => {
      const v = muted ? 0 : volume;
      audioEl.volume = v / 100;
      if (ytReady && ytPlayer?.setVolume) ytPlayer.setVolume(v);
    };
    volSlider.addEventListener("input", () => {
      volume = Number(volSlider.value);
      muted = volume === 0;
      applyVolume();
    });
    document.getElementById("btn-mute").onclick = () => {
      muted = !muted;
      volSlider.value = muted ? 0 : volume || 80;
      applyVolume();
    };

    // Album view actions
    document.getElementById("btn-album-back").onclick = () => switchView("search");
    document.getElementById("btn-album-play-all").onclick = () => {
      if (currentAlbumData?.tracks?.length) {
        playTrack(currentAlbumData.tracks[0], currentAlbumData.tracks);
      }
    };
    document.getElementById("btn-album-save-pl").onclick = () => {
      if (!currentAlbumData?.tracks?.length) return;
      playlists.push({
        id: `pl_${Date.now()}`,
        name: currentAlbumData.title,
        tracks: [...currentAlbumData.tracks],
      });
      saveJSON(PLAYLISTS_KEY, playlists);
      renderSidebarPlaylists();
      window.showToast(`Đã lưu "${currentAlbumData.title}" thành Playlist!`);
    };

    // Language switchers (English / Tiếng Việt)
    document.querySelectorAll("[data-lang-btn]").forEach((btn) => {
      btn.onclick = () => {
        window.AuraI18n?.applyLanguage(btn.dataset.langBtn, true);
      };
    });

    // Download App Modal (Windows only)
    const dlModal = document.getElementById("download-modal");
    document.getElementById("btn-download-app")?.addEventListener("click", () => {
      dlModal?.classList.remove("hidden");
    });
    document.getElementById("btn-download-close")?.addEventListener("click", () => {
      dlModal?.classList.add("hidden");
    });

    // Modal close
    document.getElementById("btn-modal-close").onclick = () => {
      document.getElementById("playlist-modal").classList.add("hidden");
    };
  }

  // ================= BOOT =================
  window.AuraI18n?.applyLanguage(window.AuraI18n.getLang(), false);
  window.AuraStudio.initUI();
  window.AuraAuth?.bindUI();
  bindEvents();
  renderLocalTracks();
  updateLikedUI();
  renderSidebarPlaylists();
  renderQueue();
  lucide.createIcons();
  loadHomeVibe("vn", "trending");

  // Auto-play shared song if opened via ?play_title=... link
  const initParams = new URLSearchParams(window.location.search);
  const sharedTitle = initParams.get("play_title");
  if (sharedTitle) {
    const sharedYt = initParams.get("play_yt");
    const sharedTrack = {
      id: sharedYt ? `yt_${sharedYt}` : `shared_${Date.now()}`,
      videoId: sharedYt || undefined,
      source: sharedYt ? "youtube" : "itunes_pending",
      title: sharedTitle,
      artist: initParams.get("play_artist") || "",
      cover: initParams.get("play_cover") || getFallbackCover(),
      duration: 0,
      durationText: "",
    };
    setTimeout(() => playTrack(sharedTrack, [sharedTrack]), 700);
  }
})();
