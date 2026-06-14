/**
 * Lyrics via LRCLIB (https://lrclib.net) — free, no API key, CORS-enabled.
 *
 * Returns synced lyrics (timed lines) when available, falling back to plain
 * text, then to a fuzzy search if the exact lookup misses.
 */

const BASE = 'https://lrclib.net/api';

/**
 * Parse an LRC string into sorted { time(seconds), text } lines.
 * Handles multiple timestamps on one line, e.g. "[00:12.34][01:10.00] text".
 */
export function parseLrc(lrc) {
  if (!lrc) return [];
  const stamp = /\[(\d+):(\d+(?:\.\d+)?)\]/g;
  const lines = [];
  for (const raw of lrc.split('\n')) {
    const stamps = [...raw.matchAll(stamp)];
    if (!stamps.length) continue;
    const text = raw.replace(stamp, '').trim();
    for (const s of stamps) {
      const time = parseInt(s[1], 10) * 60 + parseFloat(s[2]);
      lines.push({ time, text });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}

function shape(data) {
  if (!data) return null;
  const synced = parseLrc(data.syncedLyrics);
  const plain = data.plainLyrics || '';
  if (!synced.length && !plain) return null;
  return { synced, plain };
}

/**
 * Fetch lyrics for a track. `duration` (seconds) sharpens the exact match.
 * @returns {Promise<{ synced: {time:number,text:string}[], plain: string } | null>}
 */
export async function fetchLyrics({ title, artist, album, duration } = {}) {
  if (!title || !artist) return null;

  try {
    const params = new URLSearchParams({ track_name: title, artist_name: artist });
    if (album) params.set('album_name', album);
    if (duration) params.set('duration', String(Math.round(duration)));

    const res = await fetch(`${BASE}/get?${params}`);
    if (res.ok) {
      const shaped = shape(await res.json());
      if (shaped) return shaped;
    }

    // Exact lookup missed — try a fuzzy search and take the best hit.
    const sp = new URLSearchParams({ track_name: title, artist_name: artist });
    const searchRes = await fetch(`${BASE}/search?${sp}`);
    if (!searchRes.ok) return null;
    const arr = await searchRes.json();
    if (!Array.isArray(arr) || !arr.length) return null;
    // Prefer a result that actually has synced lyrics.
    const best = arr.find((x) => x.syncedLyrics) || arr[0];
    return shape(best);
  } catch {
    return null;
  }
}
