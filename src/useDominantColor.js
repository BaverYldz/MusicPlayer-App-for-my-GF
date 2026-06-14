import { useState, useEffect } from 'react';

/**
 * Returns an `rgb(...)` string for the dominant colour of an image URL, biased
 * toward saturated pixels so the result reflects the art's character instead of
 * washing out to grey. Used to tint the glow behind the record.
 *
 * Falls back silently when the image can't be read (e.g. a remote host that
 * doesn't send CORS headers taints the canvas) — the caller just gets `fallback`.
 */
export default function useDominantColor(src, fallback = 'transparent') {
  const [color, setColor] = useState(fallback);

  useEffect(() => {
    if (!src) { setColor(fallback); return; }

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';

    img.onload = () => {
      if (cancelled) return;
      try {
        const size = 16;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);

        let r = 0, g = 0, b = 0, wsum = 0;
        for (let i = 0; i < data.length; i += 4) {
          const cr = data[i], cg = data[i + 1], cb = data[i + 2], ca = data[i + 3];
          if (ca < 128) continue;
          const max = Math.max(cr, cg, cb);
          const min = Math.min(cr, cg, cb);
          const sat = max === 0 ? 0 : (max - min) / max;
          const w = 0.15 + sat; // weight vivid pixels more than muddy ones
          r += cr * w; g += cg * w; b += cb * w; wsum += w;
        }
        if (wsum === 0) { setColor(fallback); return; }
        setColor(`rgb(${Math.round(r / wsum)}, ${Math.round(g / wsum)}, ${Math.round(b / wsum)})`);
      } catch {
        setColor(fallback); // tainted canvas — no CORS access
      }
    };
    img.onerror = () => { if (!cancelled) setColor(fallback); };
    img.src = src;

    return () => { cancelled = true; };
  }, [src, fallback]);

  return color;
}
