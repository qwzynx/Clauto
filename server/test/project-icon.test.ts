import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';
import { chosenIcon, findProjectIcon, madeIcon, ProjectIcons } from '../src/projectIcon.ts';

/** A PNG header that says w×h: enough for the size check, which reads only the first 24 bytes. */
function png(w: number, h: number): Buffer {
  const b = Buffer.alloc(40);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'ascii');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
function project(files: Record<string, string | Buffer>) {
  const root = mkdtempSync(join(tmpdir(), 'clauto-icon-'));
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true });
    writeFileSync(join(root, rel), body);
  }
  return root;
}
const svg = (w: number, h: number) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}"/></svg>`;

test('a web manifest names the icon, skipping maskable-only ones', () => {
  const root = project({
    'public/manifest.webmanifest': JSON.stringify({ icons: [{ src: '/m.png', sizes: '512x512', purpose: 'maskable' }, { src: '/app-192.png', sizes: '192x192' }] }),
    'public/m.png': png(512, 512),
    'public/app-192.png': png(192, 192),
    'public/favicon.svg': svg(32, 32),
  });
  assert.equal(findProjectIcon(root)?.file, join(root, 'public/app-192.png'));
});

test('without a manifest: an icon beats a favicon, a big PNG a small one, and variants are left out', () => {
  const root = project({
    'public/favicon.ico': Buffer.from([0, 0, 1, 0]),
    'public/icon-192.png': png(192, 192),
    'public/icon-512.png': png(512, 512),
    'public/icon-maskable-512.png': png(512, 512),
    'public/badge-96.png': png(96, 96),
  });
  assert.equal(findProjectIcon(root)?.file, join(root, 'public/icon-512.png'));
});

test('wide logos, unrelated images, links out of the folder and missing folders give no icon', () => {
  const outside = project({ 'icon.png': png(256, 256) });
  const root = project({
    'public/logo.png': png(800, 200),
    'src/assets/hero.png': png(256, 256),
    'public/close-icon.svg': svg(16, 16),
  });
  symlinkSync(join(outside, 'icon.png'), join(root, 'icon.png'));
  assert.equal(findProjectIcon(root), null);
  assert.equal(findProjectIcon(join(root, 'nope')), null);
});

test('monorepo apps and Tauri icons are found', () => {
  assert.equal(findProjectIcon(project({ 'apps/web/public/apple-touch-icon.png': png(180, 180) }))?.file.endsWith('apple-touch-icon.png'), true);
  assert.equal(findProjectIcon(project({ 'src-tauri/icons/128x128.png': png(128, 128) }))?.file.endsWith('128x128.png'), true);
});

test('a project without an icon gets one made from its name, the same every time', () => {
  const icons = new ProjectIcons();
  const a = icons.get({ name: 'My Notes', dir: project({}) });
  assert.equal(a.made, true);
  assert.equal(a.type, 'image/svg+xml');
  assert.match(a.body.toString(), />MN<\/text>/);
  assert.equal(a.etag, icons.get({ name: 'My Notes', dir: '' }).etag);
  assert.match(madeIcon('<x>&'), /&#60;X/);
  const found = icons.get({ name: 'App', dir: project({ 'icon.svg': svg(64, 64) }) });
  assert.equal(found.made, false);
  assert.match(found.body.toString(), /<svg/);
});

/** A real 8-bit RGBA PNG, w×h, with each pixel from `at`. */
function realPng(w: number, h: number, at: (x: number, y: number) => [number, number, number, number]): Buffer {
  const raw = Buffer.alloc(h * (w * 4 + 1));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Buffer.from(at(x, y)).copy(raw, y * (w * 4 + 1) + 1 + x * 4);
  const chunk = (kind: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(kind, 'ascii'), data, Buffer.alloc(4)]); // the CRC isn't checked
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function ico(pngData: Buffer): Buffer {
  const head = Buffer.alloc(22);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(1, 4);
  head[6] = 32;
  head[7] = 32;
  head.writeUInt32LE(pngData.length, 14);
  head.writeUInt32LE(22, 18);
  return Buffer.concat([head, pngData]);
}
const blank = () => realPng(64, 64, () => [100, 149, 237, 255]);
const drawn = () => realPng(64, 64, (x, y) => (x > 16 && x < 48 && y > 16 && y < 48 ? [0, 0, 0, 255] : [0, 0, 0, 0]));

test('placeholder icons in one flat color are passed over, in a PNG or inside an .ico', () => {
  const root = project({ 'src-tauri/icons/128x128@2x.png': blank(), 'src-tauri/icons/icon.ico': ico(blank()) });
  assert.equal(findProjectIcon(root), null);
  const real = project({ 'src-tauri/icons/128x128@2x.png': drawn(), 'src-tauri/icons/icon.ico': ico(blank()) });
  assert.equal(findProjectIcon(real)?.file, join(real, 'src-tauri/icons/128x128@2x.png'));
});

test('an app one folder down, a logo named after its owner, and no Next.js default favicon', () => {
  const nested = project({ 'app/src-tauri/icons/icon.png': drawn(), 'frontend/src/app/favicon.ico': Buffer.alloc(10) });
  assert.equal(findProjectIcon(nested)?.file, join(nested, 'app/src-tauri/icons/icon.png'));
  const named = project({ 'public/Jane_Doe_Logo.png': drawn() });
  assert.equal(findProjectIcon(named)?.file, join(named, 'public/Jane_Doe_Logo.png'));
  // The default favicon is recognised by its exact bytes; any other file of that size still counts.
  const other = project({ 'src/app/favicon.ico': Buffer.alloc(25931, 1) });
  assert.equal(findProjectIcon(other)?.file, join(other, 'src/app/favicon.ico'));
});

test("the icon chosen in a project's settings is used, unless it leads out of the folder or isn't an image", () => {
  const root = project({ 'public/favicon.svg': svg(32, 32), 'art/mark.png': png(256, 256), 'notes.txt': 'x' });
  const outside = project({ 'secret.png': png(64, 64) });
  assert.equal(chosenIcon(root, 'art/mark.png')?.file, join(root, 'art/mark.png'));
  assert.equal(chosenIcon(root, ''), null);
  assert.equal(chosenIcon(root, 'art/missing.png'), null);
  assert.equal(chosenIcon(root, 'notes.txt'), null);
  assert.equal(chosenIcon(root, `../${outside.split('/').pop()}/secret.png`), null);
  // A link inside the folder that points outside it is followed before it is judged.
  symlinkSync(join(outside, 'secret.png'), join(root, 'art/link.png'));
  assert.equal(chosenIcon(root, 'art/link.png'), null);

  const icons = new ProjectIcons();
  assert.equal(icons.get({ name: 'App', dir: root, iconFile: 'art/mark.png' }).body.equals(png(256, 256)), true);
  // One that can't be used falls back to the icon found in the folder.
  assert.equal(icons.get({ name: 'App', dir: root, iconFile: 'notes.txt' }).type, 'image/svg+xml');
});
