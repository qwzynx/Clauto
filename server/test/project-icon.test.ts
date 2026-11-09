import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findProjectIcon, madeIcon, ProjectIcons } from '../src/projectIcon.ts';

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
