import { closeSync, openSync, readFileSync, readSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { monogram } from '../../shared/monogram.ts';

/**
 * A project's icon: the app's own, found in its folder (a web manifest's icons, then the usual icon, favicon and logo
 * files where apps keep them), or one made from its name when the app has none. Nothing is written to the project.
 */

const TYPES: Record<string, string> = {
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};
const MAX_BYTES = 1024 * 1024;

/** Where apps keep their icon, relative to the project folder; `*` is any one folder (apps/web, packages/site). */
const DIRS = [
  '',
  'public',
  'static',
  'assets',
  'assets/icons',
  'assets/images',
  'assets/icon',
  'icons',
  'resources',
  'build',
  'src',
  'src/assets',
  'src/app',
  'app',
  'app/public',
  'web/public',
  'web/static',
  'client/public',
  'frontend/public',
  'site/public',
  'www',
  'src-tauri',
  'src-tauri/icons',
  'app/src/main/res/mipmap-xxxhdpi',
  'android/app/src/main/res/mipmap-xxxhdpi',
  'ios/Runner/Assets.xcassets/AppIcon.appiconset',
  '.github',
  'docs',
  // A project whose app sits one folder down (app/, frontend/, desktop/): its own public files and Tauri icons.
  '*/public',
  '*/static',
  '*/assets',
  '*/src/app',
  '*/src-tauri',
  '*/src-tauri/icons',
  'apps/*/public',
  'apps/*/static',
  'packages/*/public',
  'packages/*/static',
];
const MANIFESTS = new Set(['manifest.webmanifest', 'manifest.json', 'site.webmanifest']);
/** Files every new app of a kind starts with, not the app's own: Next.js's default favicon. */
const BOILERPLATE = new Set(['9ecfcc8f0ead0bf3d2d7c39e084b88f41cc89a2e']);
const BOILERPLATE_SIZES = new Set([25931]);

/** Variants of an icon that look wrong as the app's face: padded for masking, single-color, or not square. */
const SKIP = /maskable|monochrome|badge|mask-icon|safari-pinned|splash|og[-_]?image|social|banner|wordmark|screenshot/i;

export interface FoundIcon {
  file: string;
  type: string;
}
interface Candidate extends FoundIcon {
  score: number;
}

function inside(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function head(file: string, n: number): Buffer {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    const read = readSync(fd, buf, 0, n, 0);
    return buf.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** Width and height when the file says (PNG header, SVG viewBox or size), else null. */
export function imageSize(file: string, type: string): { w: number; h: number } | null {
  try {
    if (type === 'image/png') {
      const b = head(file, 24);
      if (b.length < 24 || b.readUInt32BE(12) !== 0x49484452) return null; // "IHDR"
      return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
    }
    if (type === 'image/svg+xml') {
      const t = head(file, 4096).toString('utf8');
      const tag = /<svg\b[^>]*>/i.exec(t)?.[0] ?? '';
      const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(tag);
      if (vb) return { w: Number(vb[1]), h: Number(vb[2]) };
      const w = /\swidth\s*=\s*["']([\d.]+)/i.exec(tag);
      const h = /\sheight\s*=\s*["']([\d.]+)/i.exec(tag);
      if (w && h) return { w: Number(w[1]), h: Number(h[1]) };
    }
  } catch {
    /* unreadable: no size */
  }
  return null;
}

/**
 * Whether a PNG is one color all over (or fully transparent), like the plain square a new Tauri app ships as its
 * icon. Decodes the pixels: how well a file compresses can't tell a placeholder from a simple logo.
 */
export function isBlankPng(file: string | Buffer): boolean {
  try {
    const buf = typeof file === 'string' ? readFileSync(file) : file;
    if (buf.length < 33 || buf.readUInt32BE(12) !== 0x49484452) return false;
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    const depth = buf[24];
    const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[buf[25]];
    if (!channels || buf[28] !== 0 || w * h > 4096 * 4096) return false; // interlaced or odd: assume it's real
    const idat: Buffer[] = [];
    for (let at = 8; at + 8 <= buf.length; ) {
      const len = buf.readUInt32BE(at);
      const kind = buf.toString('ascii', at + 4, at + 8);
      if (kind === 'IDAT') idat.push(buf.subarray(at + 8, at + 8 + len));
      if (kind === 'IEND') break;
      at += 12 + len;
    }
    const data = inflateSync(Buffer.concat(idat));
    const bpp = Math.max(1, (channels * depth) >> 3);
    const stride = Math.ceil((w * channels * depth) / 8);
    if (data.length < h * (stride + 1)) return false;
    let prev = Buffer.alloc(stride);
    let first: Buffer | null = null;
    for (let y = 0; y < h; y++) {
      const f = data[y * (stride + 1)];
      const row = Buffer.from(data.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? row[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        const add = f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : f === 4 ? paeth(a, b, c) : 0;
        row[i] = (row[i] + add) & 0xff;
      }
      first ??= row.subarray(0, bpp);
      // Sub-byte depths compare whole bytes, which is the same test when every pixel matches.
      for (let i = 0; i < stride; i += bpp) if (row.compare(first, 0, bpp, i, Math.min(i + bpp, stride)) !== 0) return false;
      prev = row;
    }
    return true;
  } catch {
    return false;
  }
}
/** An .ico whose every image is a blank PNG. Icons stored as bitmaps aren't checked: they count as real. */
export function isBlankIco(file: string): boolean {
  try {
    const buf = readFileSync(file);
    const n = buf.readUInt16LE(4);
    if (buf.readUInt16LE(2) !== 1 || n === 0) return false;
    for (let i = 0; i < n; i++) {
      const size = buf.readUInt32LE(6 + i * 16 + 8);
      const at = buf.readUInt32LE(6 + i * 16 + 12);
      if (!isBlankPng(buf.subarray(at, at + size))) return false;
    }
    return true;
  } catch {
    return false;
  }
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** How good a file looks as the app's icon, by its name, kind and size; null when it shouldn't be used at all. */
function score(name: string, file: string, type: string, base: number | null): number | null {
  const n = name.toLowerCase();
  if (SKIP.test(n)) return null;
  const stem = n.slice(0, n.length - extname(n).length);
  let s =
    base ??
    (/^(app[-_ ]?)?icon([-_.@]?\d+(x\d+)?)?(@\dx)?$/.test(stem) || /^ic_launcher(_round)?$/.test(stem)
      ? 80
      : /^apple-touch-icon/.test(stem)
        ? 75
        : /^(android-chrome|mstile)/.test(stem)
          ? 70
          : /^logo([-_.]?\d+)?$/.test(stem)
            ? 65
            : /^\d+x\d+(@\dx)?$/.test(stem) // Tauri and Electron icon sets
              ? 60
              : /(^|[^a-z])logo/.test(stem) || /logo$/.test(stem) // "Acme_Logo", "logo-dark"
                ? 58
                : /^favicon/.test(stem)
                  ? 55
                  : /^(app[-_ ]?)?icon/.test(stem)
                    ? 35
                    : null);
  if (s === null) return null;
  if (type === 'image/svg+xml') s += 18;
  else if (type === 'image/x-icon') s -= 25; // often only 16 or 32 pixels
  const size = imageSize(file, type);
  if ((type === 'image/png' && size && isBlankPng(file)) || (type === 'image/x-icon' && isBlankIco(file))) return null; // a placeholder: one color all over
  if (size && size.w > 0 && size.h > 0) {
    const ratio = Math.max(size.w, size.h) / Math.min(size.w, size.h);
    if (ratio > 1.6) return null; // a wide logo or banner, not an icon
    if (type !== 'image/svg+xml') {
      if (size.w < 32) s -= 25;
      s += (Math.min(size.w, 512) / 512) * 20;
    }
  }
  return s;
}

function usable(file: string): string | null {
  const type = TYPES[extname(file).toLowerCase()];
  if (!type) return null;
  try {
    const st = statSync(file);
    if (!st.isFile() || st.size === 0 || st.size > MAX_BYTES) return null;
    if (BOILERPLATE_SIZES.has(st.size) && BOILERPLATE.has(createHash('sha1').update(readFileSync(file)).digest('hex'))) return null;
    return type;
  } catch {
    return null;
  }
}

/** The icons a web manifest lists, resolved against its folder (a leading "/" is the folder it is served from). */
function manifestIcons(root: string, manifest: string, dir: string): Candidate[] {
  let json: { icons?: { src?: unknown; sizes?: unknown; purpose?: unknown }[] };
  try {
    json = JSON.parse(readFileSync(manifest, 'utf8'));
  } catch {
    return [];
  }
  const out: Candidate[] = [];
  for (const icon of Array.isArray(json?.icons) ? json.icons : []) {
    if (typeof icon?.src !== 'string' || /^[a-z]+:/i.test(icon.src)) continue;
    const purpose = typeof icon.purpose === 'string' ? icon.purpose.split(/\s+/) : ['any'];
    if (!purpose.includes('any')) continue;
    const file = resolve(dir, icon.src.replace(/^\/+/, '').split(/[?#]/)[0]);
    if (!inside(root, file)) continue;
    const type = usable(file);
    if (!type) continue;
    const s = score(file.split(/[\\/]/).pop()!, file, type, 100);
    if (s !== null) out.push({ file, type, score: s });
  }
  return out;
}

function expand(root: string, pattern: string): string[] {
  const parts = pattern.split('/');
  let dirs = [root];
  for (const part of parts.filter(Boolean)) {
    const next: string[] = [];
    for (const d of dirs) {
      if (part !== '*') next.push(join(d, part));
      else {
        try {
          for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') next.push(join(d, e.name));
        } catch {
          /* no such folder */
        }
      }
    }
    dirs = next;
  }
  return dirs;
}

/** The best icon in the project folder, or null when the app has none. */
export function findProjectIcon(projectDir: string): FoundIcon | null {
  let root: string;
  try {
    root = realpathSync(projectDir);
    if (!statSync(root).isDirectory()) return null;
  } catch {
    return null;
  }
  const found: Candidate[] = [];
  for (const pattern of DIRS) {
    for (const dir of expand(root, pattern)) {
      let names: string[];
      try {
        names = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of names) {
        const file = join(dir, name);
        if (MANIFESTS.has(name.toLowerCase())) {
          found.push(...manifestIcons(root, file, dir));
          continue;
        }
        const type = usable(file);
        if (!type) continue;
        const s = score(name, file, type, null);
        if (s !== null) found.push({ file, type, score: s });
      }
    }
  }
  // The file may be a link out of the project: only what really lies inside it is served.
  const best = found
    .filter((c) => {
      try {
        return inside(root, realpathSync(c.file));
      } catch {
        return false;
      }
    })
    .sort((a, b) => b.score - a.score)[0];
  return best ? { file: best.file, type: best.type } : null;
}

// Hue pairs for the made icon, one per monogram color (same order as MONOGRAM_HUES): a light and a deep stop.
const HUES = [258, 160, 38, 217, 330, 172, 24, 199, 84, 0];

/** An icon made from the project's name: its two letters on a gradient in the project's own color. */
export function madeIcon(name: string): string {
  const { letters, index } = monogram(name.trim() || '?');
  let h = 0;
  for (const ch of name) h = (h * 131 + ch.charCodeAt(0)) >>> 0;
  const hue = HUES[index];
  // Yellows and limes are bright at any lightness: they go deeper so the white letters still read.
  const pale = hue >= 30 && hue <= 100;
  const light = `hsl(${hue} 78% ${pale ? 52 : 64}%)`;
  const deep = `hsl(${(hue + 18) % 360} 62% ${pale ? 32 : 40}%)`;
  // A soft disc in one corner, picked by the name, so projects of the same color still differ.
  const corners = [
    [52, 10],
    [12, 54],
    [56, 56],
    [8, 8],
  ];
  const [cx, cy] = corners[h % corners.length];
  const esc = letters.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);
  const size = letters.length > 1 ? 25 : 31;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">` +
    `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${light}"/><stop offset="1" stop-color="${deep}"/></linearGradient>` +
    `<linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".22"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>` +
    `<rect width="64" height="64" fill="url(#g)"/>` +
    `<circle cx="${cx}" cy="${cy}" r="22" fill="#fff" fill-opacity=".13"/>` +
    `<rect width="64" height="64" fill="url(#s)"/>` +
    `<text x="32" y="32" dy=".35em" text-anchor="middle" font-family="Inter, 'Segoe UI', system-ui, -apple-system, sans-serif" font-size="${size}" font-weight="700" letter-spacing="-.5" fill="#fff" fill-opacity=".96">${esc}</text>` +
    `</svg>`
  );
}

export interface IconResponse {
  body: Buffer;
  type: string;
  etag: string;
  made: boolean;
}

/** Looks up icons at most this often per folder: a project's icon changes rarely, and the lookup reads a few dozen folders. */
const TTL_MS = 30_000;

/**
 * The image a project's settings name as its icon: a path inside the project folder. One that leads out of the
 * folder (through `..` or a link), is missing, too large or not an image is not used.
 */
export function chosenIcon(projectDir: string, iconFile: string | undefined): FoundIcon | null {
  const rel = iconFile?.trim();
  if (!rel) return null;
  try {
    const root = realpathSync(projectDir);
    const file = realpathSync(resolve(root, rel));
    if (file !== root && !file.startsWith(root + sep)) return null;
    const type = usable(file);
    return type ? { file, type } : null;
  } catch {
    return null;
  }
}

export class ProjectIcons {
  private cache = new Map<string, { at: number; icon: FoundIcon | null }>();

  get(project: { name: string; dir: string; iconFile?: string }): IconResponse {
    const key = `${project.dir}\0${project.iconFile ?? ''}`;
    let hit = this.cache.get(key);
    if (!hit || Date.now() - hit.at > TTL_MS) {
      // The image chosen in the project's settings comes first; one that is gone or unusable falls back to the search.
      hit = { at: Date.now(), icon: project.dir ? (chosenIcon(project.dir, project.iconFile) ?? findProjectIcon(project.dir)) : null };
      this.cache.set(key, hit);
    }
    if (hit.icon) {
      try {
        const body = readFileSync(hit.icon.file);
        const etag = `"f-${createHash('sha1').update(hit.icon.file).update(body).digest('hex').slice(0, 16)}"`;
        return { body, type: hit.icon.type, etag, made: false };
      } catch {
        this.cache.delete(key); // gone since the lookup: make one this time, look again next time
      }
    }
    const svg = madeIcon(project.name);
    const body = Buffer.from(svg);
    return { body, type: 'image/svg+xml', etag: `"m-${createHash('sha1').update(body).digest('hex').slice(0, 16)}"`, made: true };
  }
}
