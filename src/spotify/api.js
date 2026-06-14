/**
 * Spotify Web API helpers
 *
 * Fetches playlist data and normalises track objects into a shape
 * compatible with the local playlist format:
 *   { title, artist, art, uri }
 */

import { getAccessToken } from './auth.js';

const API_BASE = 'https://api.spotify.com/v1';

async function fetchWithRetry(url, options, retries = 3) {
  for (let i = 0; i <= retries; i++) {
    const res = await fetch(url, options);
    if (res.ok || (res.status < 500 && res.status !== 429)) return res;
    if (i < retries) await new Promise((r) => setTimeout(r, 1000 * (i + 1)));
  }
  return fetch(url, options);
}

/**
 * Parse a Spotify playlist URL or URI and return the playlist ID.
 *
 * Accepts:
 *   - https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M
 *   - https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=...
 *   - spotify:playlist:37i9dQZF1DXcBWIGoYBM5M
 *
 * @param {string} input
 * @returns {string|null} playlist ID or null if not recognised
 */
export function parsePlaylistUrl(input) {
  if (!input) return null;

  const trimmed = input.trim();

  // Spotify URI format
  const uriMatch = trimmed.match(/^spotify:playlist:([a-zA-Z0-9]+)$/);
  if (uriMatch) return uriMatch[1];

  // Web URL format
  try {
    const url = new URL(trimmed);
    if (url.hostname === 'open.spotify.com') {
      const parts = url.pathname.split('/');
      const idx = parts.indexOf('playlist');
      if (idx !== -1 && parts[idx + 1]) {
        return parts[idx + 1];
      }
    }
  } catch {
    // not a valid URL
  }

  return null;
}

/**
 * Fetch all tracks from a Spotify playlist (handles pagination).
 *
 * @param {string} playlistId
 * @returns {Promise<Array<{ title: string, artist: string, art: string, uri: string }>>}
 */
export async function fetchPlaylistTracks(playlistId) {
  const token = await getAccessToken();
  if (!token) throw new Error('Not authenticated with Spotify');

  const res = await fetchWithRetry(`${API_BASE}/playlists/${playlistId}?market=from_token`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Spotify API error ${res.status}: ${text}`);
  }

  const data = await res.json();
  const tracks = [];

  // The full playlist response nests tracks under `items` or `tracks`
  const container = data.tracks || data.items;
  const items = container?.items || [];

  for (const entry of items) {
    // Track data may be under `track` or `item` depending on API version
    const t = entry.track || entry.item;
    if (!t || !t.uri) continue;

    tracks.push({
      title: t.name,
      artist: t.artists.map((a) => a.name).join(', '),
      art: t.album?.images?.[0]?.url ?? null,
      uri: t.uri,
    });
  }

  // Fill in missing album art via search (local files, etc.)
  const missing = tracks.filter((t) => !t.art);
  if (missing.length > 0) {
    await Promise.all(missing.map(async (t) => {
      try {
        const q = encodeURIComponent(`${t.title} ${t.artist}`);
        const searchRes = await fetchWithRetry(
          `${API_BASE}/search?q=${q}&type=track&limit=1&market=from_token`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        if (searchRes.ok) {
          const searchData = await searchRes.json();
          const found = searchData.tracks?.items?.[0];
          if (found?.album?.images?.[0]?.url) {
            t.art = found.album.images[0].url;
          }
        }
      } catch {
        // ignore — just won't have art
      }
    }));
  }

  return tracks;
}

/**
 * Search Spotify for tracks. Returns the same normalised track shape as
 * fetchPlaylistTracks so results can be played directly.
 *
 * @param {string} query
 * @param {number} limit
 * @returns {Promise<Array<{ title, artist, art, uri }>>}
 */
export async function searchTracks(query, limit = 20) {
  const token = await getAccessToken();
  if (!token) throw new Error('Not authenticated with Spotify');
  if (!query || !query.trim()) return [];

  const q = encodeURIComponent(query.trim());
  const res = await fetchWithRetry(
    `${API_BASE}/search?q=${q}&type=track&limit=${limit}&market=from_token`,
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Spotify search error ${res.status}: ${text}`);
  }

  const data = await res.json();
  return (data.tracks?.items || [])
    .filter((t) => t && t.uri)
    .map((t) => ({
      title: t.name,
      artist: t.artists.map((a) => a.name).join(', '),
      art: t.album?.images?.[0]?.url ?? null,
      uri: t.uri,
    }));
}

/**
 * Fetch the current user's playlists.
 *
 * @returns {Promise<Array<{ id: string, name: string, image: string|null, trackCount: number }>>}
 */
export async function fetchMyPlaylists() {
  const token = await getAccessToken();
  if (!token) throw new Error('Not authenticated with Spotify');

  const playlists = [];
  let url = `${API_BASE}/me/playlists?limit=50`;

  while (url) {
    const res = await fetchWithRetry(url, {
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Spotify API error ${res.status}: ${text}`);
    }

    const data = await res.json();
    for (const p of data.items) {
      playlists.push({
        id: p.id,
        name: p.name,
        image: p.images?.[0]?.url ?? null,
        trackCount: p.tracks?.total ?? 0,
      });
    }
    url = data.next;
  }

  return playlists;
}

/**
 * Start playback on a specific Connect device (the Web Playback SDK player).
 *
 * Prefer a context (playlist URI) so the full queue — including >100 tracks —
 * is handled by Spotify and next/prev work natively. Falls back to an explicit
 * list of track URIs (capped at Spotify's 100-URI limit) when no context exists.
 *
 * @param {string} deviceId
 * @param {{ contextUri?: string, uris?: string[], offsetUri?: string, offsetIndex?: number }} opts
 */
export async function startPlayback(deviceId, { contextUri, uris, offsetUri, offsetIndex = 0 } = {}) {
  const token = await getAccessToken();
  if (!token) throw new Error('Not authenticated with Spotify');

  const body = {};
  if (contextUri) {
    body.context_uri = contextUri;
    body.offset = offsetUri ? { uri: offsetUri } : { position: offsetIndex };
  } else if (uris && uris.length) {
    body.uris = uris.slice(0, 100);
    body.offset = { position: Math.min(offsetIndex, 99) };
  } else {
    return; // nothing to play
  }

  const res = await fetch(
    `${API_BASE}/me/player/play?device_id=${encodeURIComponent(deviceId)}`,
    {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );

  // 204 = success with no content; 202 = accepted (device waking up)
  if (!res.ok && res.status !== 204) {
    const text = await res.text();
    throw new Error(`Spotify play failed (${res.status}): ${text}`);
  }
}

/** Toggle shuffle on a device. Best-effort — failures are swallowed. */
export async function setShuffle(deviceId, state) {
  const token = await getAccessToken();
  if (!token) return;
  await fetch(
    `${API_BASE}/me/player/shuffle?state=${state ? 'true' : 'false'}&device_id=${encodeURIComponent(deviceId)}`,
    { method: 'PUT', headers: { Authorization: `Bearer ${token}` } },
  ).catch(() => {});
}

/** Set repeat mode ('off' | 'track' | 'context') on a device. Best-effort. */
export async function setRepeat(deviceId, state) {
  const token = await getAccessToken();
  if (!token) return;
  await fetch(
    `${API_BASE}/me/player/repeat?state=${state}&device_id=${encodeURIComponent(deviceId)}`,
    { method: 'PUT', headers: { Authorization: `Bearer ${token}` } },
  ).catch(() => {});
}

/**
 * Fetch basic playlist metadata (name, image).
 *
 * @param {string} playlistId
 * @returns {Promise<{ name: string, image: string|null }>}
 */
export async function fetchPlaylistInfo(playlistId) {
  const token = await getAccessToken();
  if (!token) throw new Error('Not authenticated with Spotify');

  const res = await fetchWithRetry(
    `${API_BASE}/playlists/${playlistId}?fields=name,images`,
    { headers: { Authorization: `Bearer ${token}` } },
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Spotify API error ${res.status}: ${text}`);
  }

  const data = await res.json();
  return {
    name: data.name,
    image: data.images?.[0]?.url ?? null,
  };
}
