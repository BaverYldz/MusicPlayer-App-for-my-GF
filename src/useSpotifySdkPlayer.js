/**
 * React hook for REAL Spotify playback via the Spotify Web Playback SDK.
 *
 * Unlike useSpotifyPlayer (which bridges Spotify metadata to YouTube audio),
 * this plays the actual Spotify stream. It turns the app into a Spotify Connect
 * device and starts tracks through the Web API, targeting that device.
 *
 * Requirements:
 *   - Spotify Premium account
 *   - A Widevine/EME-capable runtime (the castlabs Electron build)
 *   - The `streaming` OAuth scope (requested in spotify/auth.js)
 *
 * Exposes the same interface as useAudioPlayer / useSpotifyPlayer, plus
 * `playIndex`, `ready`, `loading`, and `error`.
 */

import { useState, useEffect, useRef, useCallback } from 'react';
import { getAccessToken } from './spotify/auth.js';
import { startPlayback, setShuffle, setRepeat } from './spotify/api.js';

const SDK_SRC = 'https://sdk.scdn.co/spotify-player.js';

// Load the Web Playback SDK script once and resolve when it's ready.
let sdkPromise = null;
function loadSdk() {
  if (window.Spotify) return Promise.resolve();
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    const prev = window.onSpotifyWebPlaybackSDKReady;
    window.onSpotifyWebPlaybackSDKReady = () => {
      if (typeof prev === 'function') prev();
      resolve();
    };
    const script = document.createElement('script');
    script.src = SDK_SRC;
    script.async = true;
    script.onerror = () => { sdkPromise = null; reject(new Error('Failed to load Spotify SDK')); };
    document.body.appendChild(script);
  });
  return sdkPromise;
}

const EMPTY = [];

export default function useSpotifySdkPlayer(tracks = EMPTY, playMode = 'normal', { enabled = false, contextUri = null } = {}) {
  const playerRef = useRef(null);
  const deviceIdRef = useRef(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [progress, setProgress] = useState(0);
  const [sdkTrack, setSdkTrack] = useState(null);

  const [volume, setVolumeState] = useState(() => {
    const saved = localStorage.getItem('cupid-volume');
    return saved !== null ? parseFloat(saved) : 1;
  });
  const [muted, setMuted] = useState(false);

  // Refs mirror latest values so stable callbacks see fresh data.
  const tracksRef = useRef(tracks); tracksRef.current = tracks;
  const contextRef = useRef(contextUri); contextRef.current = contextUri;
  const durationRef = useRef(0);
  const volumeRef = useRef(volume); volumeRef.current = volume;
  const sdkTrackRef = useRef(null); sdkTrackRef.current = sdkTrack;
  const pendingPlayRef = useRef(null); // index queued before the device is ready
  const lastPosRef = useRef(null);     // { position(ms), ts, paused } for smooth progress

  // ── Core: play a track by index ───────────────────────────
  const playIndex = useCallback(async (i) => {
    const list = tracksRef.current;
    if (!list.length) return;
    const idx = Math.max(0, Math.min(i, list.length - 1));

    if (!deviceIdRef.current) {
      pendingPlayRef.current = idx; // flushed by the 'ready' handler
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await startPlayback(deviceIdRef.current, {
        contextUri: contextRef.current,
        uris: list.map((t) => t.uri).filter(Boolean),
        offsetUri: list[idx]?.uri,
        offsetIndex: idx,
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  // ── Connect / disconnect the SDK player ───────────────────
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let player = null;

    loadSdk().then(() => {
      if (cancelled) return;
      player = new window.Spotify.Player({
        name: 'Dianita Player',
        getOAuthToken: (cb) => { getAccessToken().then((t) => t && cb(t)).catch(() => {}); },
        volume: volumeRef.current,
      });
      playerRef.current = player;

      player.addListener('ready', ({ device_id }) => {
        deviceIdRef.current = device_id;
        setReady(true);
        setError(null);
        if (pendingPlayRef.current !== null) {
          const idx = pendingPlayRef.current;
          pendingPlayRef.current = null;
          playIndex(idx);
        }
      });

      player.addListener('not_ready', () => { setReady(false); });

      player.addListener('player_state_changed', (state) => {
        if (!state) return;
        const cur = state.track_window?.current_track;
        if (cur) {
          setSdkTrack({
            title: cur.name,
            artist: (cur.artists || []).map((a) => a.name).join(', '),
            art: cur.album?.images?.[0]?.url ?? null,
            uri: cur.uri,
          });
        }
        setIsPlaying(!state.paused);
        durationRef.current = state.duration / 1000;
        setDuration(state.duration / 1000);
        setCurrentTime(state.position / 1000);
        if (state.duration) setProgress(state.position / state.duration);
        lastPosRef.current = { position: state.position, ts: Date.now(), paused: state.paused };
      });

      const fail = (msg) => () => setError(msg);
      player.addListener('initialization_error', ({ message }) => setError(message));
      player.addListener('authentication_error', fail('Spotify login expired — please log in again.'));
      player.addListener('account_error', fail('Spotify Premium is required for in-app playback.'));
      player.addListener('playback_error', ({ message }) => setError(message));

      player.connect();
    }).catch((err) => { if (!cancelled) setError(err.message); });

    return () => {
      cancelled = true;
      try { player?.disconnect(); } catch {}
      playerRef.current = null;
      deviceIdRef.current = null;
      pendingPlayRef.current = null;
      lastPosRef.current = null;
      setReady(false);
      setIsPlaying(false);
    };
  }, [enabled, playIndex]);

  // ── Auto-play track 0 when a new playlist loads ───────────
  useEffect(() => {
    if (!enabled || tracks.length === 0) return;
    playIndex(0);
    // tracks identity changes only when a new playlist is loaded
  }, [enabled, tracks, playIndex]);

  // ── Smooth progress between state-change events ────────────
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => {
      const lp = lastPosRef.current;
      if (!lp || lp.paused) return;
      const pos = lp.position + (Date.now() - lp.ts);
      setCurrentTime(pos / 1000);
      if (durationRef.current) setProgress(Math.min(1, pos / 1000 / durationRef.current));
    }, 250);
    return () => clearInterval(id);
  }, [enabled]);

  // ── Apply shuffle/repeat when playMode changes ────────────
  useEffect(() => {
    if (!enabled || !ready || !deviceIdRef.current) return;
    const id = deviceIdRef.current;
    if (playMode === 'shuffle') { setShuffle(id, true); setRepeat(id, 'context'); }
    else if (playMode === 'repeat') { setShuffle(id, false); setRepeat(id, 'track'); }
    else { setShuffle(id, false); setRepeat(id, 'off'); }
  }, [enabled, ready, playMode]);

  // ── Transport controls ────────────────────────────────────
  const togglePlay = useCallback(() => {
    // Nothing started yet — begin from the top of the loaded playlist.
    if (!sdkTrackRef.current && tracksRef.current.length) {
      playIndex(0);
      return;
    }
    playerRef.current?.togglePlay();
  }, [playIndex]);

  const next = useCallback(() => { playerRef.current?.nextTrack(); }, []);

  const prev = useCallback(() => {
    if ((lastPosRef.current?.position ?? 0) > 3000) {
      playerRef.current?.seek(0);
    } else {
      playerRef.current?.previousTrack();
    }
  }, []);

  const seek = useCallback((fraction) => {
    const ms = Math.min(fraction, 1) * durationRef.current * 1000;
    playerRef.current?.seek(ms);
  }, []);

  const setVolume = useCallback((v) => {
    const clamped = Math.max(0, Math.min(1, v));
    setVolumeState(clamped);
    playerRef.current?.setVolume(clamped);
    localStorage.setItem('cupid-volume', clamped);
    if (clamped > 0) setMuted(false);
  }, []);

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      const nextMuted = !m;
      playerRef.current?.setVolume(nextMuted ? 0 : volumeRef.current);
      return nextMuted;
    });
  }, []);

  const track = sdkTrack ?? tracks[0] ?? { title: 'No track', artist: '', art: null, uri: null };
  const trackIndex = sdkTrack ? tracks.findIndex((t) => t.uri === sdkTrack.uri) : 0;

  return {
    track,
    trackIndex: trackIndex < 0 ? 0 : trackIndex,
    isPlaying,
    progress,
    duration,
    currentTime,
    togglePlay,
    next,
    prev,
    seek,
    volume,
    setVolume,
    muted,
    toggleMute,
    playIndex,
    ready,
    loading,
    error,
  };
}
