import type { Action } from 'svelte/action';

type Plate = 'light' | 'dark' | null;
interface Look {
  /** The part of the image that isn't empty border, in 0..1 of its size; null when the image already fills its box. */
  crop: { x: number; y: number; w: number; h: number } | null;
  /** The border's color, to fill the square around a trimmed logo; null when the border is clear. */
  fill: string | null;
  plate: Plate;
}
const looks = new Map<string, Look>();
const N = 64;

function pixels(src: CanvasImageSource, n = N): Uint8ClampedArray | null {
  const c = document.createElement('canvas');
  c.width = c.height = n;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(src, 0, 0, n, n);
  return ctx.getImageData(0, 0, n, n).data;
}

/**
 * How to show an icon well in a small square:
 * - A logo sitting in a wide empty border (a wordmark in the middle of a black square) is trimmed to what it draws,
 *   so it fills the mark instead of shrinking to a few pixels.
 * - A logo drawn in one dark (or light) color on a clear background vanishes on a page of the same shade, like a
 *   black mark in the dark theme: it gets a plate behind it, white under a dark logo, near-black under a light one.
 * App icons that already fill their own tile are left as they are.
 */
function lookOf(img: HTMLImageElement): Look {
  const hit = looks.get(img.src);
  if (hit) return hit;
  const look: Look = { crop: null, fill: null, plate: null };
  try {
    const px = pixels(img);
    if (px) {
      const at = (x: number, y: number) => (y * N + x) * 4;
      const corners = [at(0, 0), at(N - 1, 0), at(0, N - 1), at(N - 1, N - 1)];
      const near = (i: number, j: number) => Math.abs(px[i + 3] - px[j + 3]) < 48 && (px[i + 3] < 32 || [0, 1, 2].every((k) => Math.abs(px[i + k] - px[j + k]) < 40));
      if (corners.every((c) => near(c, corners[0]))) {
        let x0 = N, y0 = N, x1 = -1, y1 = -1;
        for (let y = 0; y < N; y++)
          for (let x = 0; x < N; x++)
            if (!near(at(x, y), corners[0])) {
              x0 = Math.min(x0, x);
              y0 = Math.min(y0, y);
              x1 = Math.max(x1, x);
              y1 = Math.max(y1, y);
            }
        const w = x1 - x0 + 1;
        const h = y1 - y0 + 1;
        if (x1 >= 0 && w * h < N * N * 0.6) {
          const pad = Math.max(w, h) * 0.08;
          look.crop = { x: Math.max(0, x0 - pad) / N, y: Math.max(0, y0 - pad) / N, w: Math.min(N, w + 2 * pad) / N, h: Math.min(N, h + 2 * pad) / N };
          const c = corners[0];
          look.fill = px[c + 3] < 32 ? null : `rgba(${px[c]}, ${px[c + 1]}, ${px[c + 2]}, ${px[c + 3] / 255})`;
        }
      }
    }
    const shown = look.crop ? trimmed(img, look) : img;
    const q = pixels(shown, 32);
    if (q) {
      let solid = 0;
      let lum = 0;
      for (let i = 0; i < q.length; i += 4) {
        if (q[i + 3] < 128) continue;
        solid++;
        lum += (0.2126 * q[i] + 0.7152 * q[i + 1] + 0.0722 * q[i + 2]) / 255;
      }
      if (solid > 0 && solid < 32 * 32 * 0.65) {
        const avg = lum / solid;
        look.plate = avg < 0.3 ? 'light' : avg > 0.8 ? 'dark' : null;
      }
    }
  } catch {
    /* unreadable pixels: show it as it is */
  }
  looks.set(img.src, look);
  return look;
}

/** The image cut to its content and centered in a square, the border's color around it. */
function trimmed(img: HTMLImageElement, look: Look): HTMLCanvasElement {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  if (look.fill) {
    ctx.fillStyle = look.fill;
    ctx.fillRect(0, 0, S, S);
  }
  const r = look.crop!;
  const sw = r.w * img.naturalWidth;
  const sh = r.h * img.naturalHeight;
  const k = S / Math.max(sw, sh);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, r.x * img.naturalWidth, r.y * img.naturalHeight, sw, sh, (S - sw * k) / 2, (S - sh * k) / 2, sw * k, sh * k);
  return c;
}

/**
 * Puts a project's icon over its letter mark: the app's own icon from its folder, or the one the server makes from its
 * name. The letters stay underneath until the image has loaded, and come back when it can't (offline, a removed project).
 * Use on the mark itself: `<span class="mono" use:projectIcon={p.id}>{letters}</span>`.
 */
export const projectIcon: Action<HTMLElement, number | null | undefined> = (node, id) => {
  let img: HTMLImageElement | null = null;
  let shown: HTMLElement | null = null;

  function clear() {
    shown?.remove();
    shown = null;
    img = null;
    node.classList.remove('picon', 'picon-plate-light', 'picon-plate-dark');
  }

  function set(next: number | null | undefined) {
    clear();
    if (next == null) return;
    const el = document.createElement('img');
    el.alt = '';
    el.decoding = 'async';
    el.draggable = false;
    el.onload = () => {
      if (img !== el) return;
      const look = lookOf(el);
      shown = look.crop ? trimmed(el, look) : el;
      shown.classList.add('picon-img');
      shown.setAttribute('aria-hidden', 'true');
      node.appendChild(shown);
      node.classList.add('picon');
      if (look.plate) node.classList.add(`picon-plate-${look.plate}`);
    };
    el.onerror = () => {
      if (img === el) img = null;
    };
    img = el;
    el.src = `/api/projects/${next}/icon`;
  }

  set(id);
  return { update: set, destroy: clear };
};
