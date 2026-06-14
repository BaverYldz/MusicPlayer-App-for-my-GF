import { useState, useEffect, useRef } from 'react';
import { fetchLyrics } from './lyrics.js';

/**
 * Synced-lyrics overlay. Fetches lyrics for the current track and highlights
 * the active line against `currentTime`, auto-scrolling it into view. Falls
 * back to plain (unsynced) lyrics, then to a friendly empty state.
 */
export default function Lyrics({ track, currentTime, duration, onClose }) {
  const [data, setData] = useState(null); // { synced, plain }
  const [status, setStatus] = useState('loading'); // loading | ok | none
  const activeRef = useRef(null);
  const scrollRef = useRef(null);

  useEffect(() => {
    if (!track?.title) { setStatus('none'); return; }
    let cancelled = false;
    setStatus('loading');
    setData(null);
    fetchLyrics({ title: track.title, artist: track.artist, duration })
      .then((r) => {
        if (cancelled) return;
        if (!r) { setStatus('none'); return; }
        setData(r);
        setStatus('ok');
      });
    return () => { cancelled = true; };
  }, [track?.title, track?.artist, duration]);

  const synced = data?.synced ?? [];
  // Index of the current line: last line whose time has passed.
  let activeIdx = -1;
  if (synced.length) {
    for (let i = 0; i < synced.length; i++) {
      if (synced[i].time <= currentTime + 0.25) activeIdx = i;
      else break;
    }
  }

  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [activeIdx]);

  return (
    <div className="lyrics-overlay">
      <div className="lyrics-header">
        <span className="lyrics-title">{track?.title || 'lyrics'}</span>
        <button className="lyrics-close" onClick={onClose} aria-label="close lyrics">×</button>
      </div>
      <div className="lyrics-body" ref={scrollRef}>
        {status === 'loading' && <div className="lyrics-status">finding lyrics…</div>}
        {status === 'none' && <div className="lyrics-status">no lyrics found 💔</div>}
        {status === 'ok' && synced.length > 0 && (
          synced.map((line, i) => (
            <div
              key={`${line.time}-${i}`}
              ref={i === activeIdx ? activeRef : null}
              className={`lyrics-line ${i === activeIdx ? 'active' : ''} ${i < activeIdx ? 'past' : ''}`}
            >
              {line.text || '♪'}
            </div>
          ))
        )}
        {status === 'ok' && synced.length === 0 && data?.plain && (
          <div className="lyrics-plain">{data.plain}</div>
        )}
      </div>
    </div>
  );
}
