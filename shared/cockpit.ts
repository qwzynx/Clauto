// The Cockpit's layout: boxes on a grid of 12 columns and rows of a fixed height. Each kind of box has a size it
// starts at and limits it can be resized within. A box that is moved or resized onto others pushes them down, and
// every box then floats up as far as it can, so the grid never has holes above a box. The server keeps the layout
// (PUT /api/cockpit) and checks it with parseLayout; the web app arranges it with the same functions.
import { PROVIDERS, type Provider } from './types.ts';

export const COLS = 12;
/** A box's top edge stays above this row: far more than any screen needs, and a bound on what is stored. */
export const MAX_ROWS = 400;
export const MAX_BOXES = 24;

export const BOX_KINDS = [
  'usage',
  'account',
  'autopilot',
  'projects',
  'today',
  'board',
  'numbers',
  'usage-chart',
  'estimates',
  'cards',
  'where',
  'models',
  'heading',
  'windows',
] as const;
export type BoxKind = (typeof BOX_KINDS)[number];

export const PERIODS = ['day', 'week'] as const;
export const MEASURES = ['window', 'week'] as const;

/** What a box shows, for the kinds that can show more than one thing. */
export interface BoxOpts {
  provider?: Provider;
  projectId?: number;
  period?: (typeof PERIODS)[number];
  measure?: (typeof MEASURES)[number];
}

export interface CockpitBox {
  id: string;
  kind: BoxKind;
  /** Column of the left edge, 0 to COLS - w. */
  x: number;
  /** Row of the top edge, from 0. */
  y: number;
  /** Width in columns. */
  w: number;
  /** Height in rows. */
  h: number;
  opts?: BoxOpts;
}

export interface CockpitLayout {
  boxes: CockpitBox[];
}

export interface BoxSpec {
  /** The size a new box starts at. */
  w: number;
  h: number;
  minW: number;
  minH: number;
  maxH: number;
  /** More than one can be on the Cockpit (each showing another account, project or period). */
  multi: boolean;
  /** Only with autopilot: hidden in simple mode. */
  autopilot?: true;
  /** The options it takes. */
  opts?: readonly (keyof BoxOpts)[];
}

export const BOX_SPECS: Record<BoxKind, BoxSpec> = {
  usage: { w: 12, h: 6, minW: 4, minH: 4, maxH: 12, multi: false },
  account: { w: 4, h: 5, minW: 3, minH: 4, maxH: 10, multi: true, opts: ['provider'] },
  autopilot: { w: 5, h: 12, minW: 4, minH: 8, maxH: 24, multi: false, autopilot: true },
  projects: { w: 3, h: 12, minW: 3, minH: 6, maxH: 24, multi: false },
  today: { w: 4, h: 12, minW: 3, minH: 6, maxH: 24, multi: false },
  board: { w: 12, h: 10, minW: 4, minH: 6, maxH: 24, multi: true, opts: ['projectId'] },
  numbers: { w: 12, h: 3, minW: 3, minH: 3, maxH: 8, multi: false },
  'usage-chart': { w: 8, h: 8, minW: 4, minH: 6, maxH: 16, multi: true, opts: ['provider', 'period', 'measure'] },
  estimates: { w: 6, h: 7, minW: 3, minH: 6, maxH: 14, multi: false },
  cards: { w: 6, h: 7, minW: 3, minH: 6, maxH: 14, multi: false },
  where: { w: 4, h: 7, minW: 3, minH: 5, maxH: 16, multi: true, opts: ['provider', 'period'] },
  models: { w: 4, h: 7, minW: 3, minH: 5, maxH: 16, multi: true, opts: ['provider', 'period'] },
  heading: { w: 4, h: 7, minW: 3, minH: 6, maxH: 12, multi: true, opts: ['provider'] },
  windows: { w: 8, h: 4, minW: 4, minH: 3, maxH: 8, multi: true, opts: ['provider'] },
};

/** The Cockpit as it comes: the usage dials along the top, then autopilot (not in simple mode), the projects and the day. */
export function defaultLayout(simple: boolean): CockpitLayout {
  const boxes: CockpitBox[] = simple
    ? [
        { id: 'usage', kind: 'usage', x: 0, y: 0, w: 12, h: 5 },
        { id: 'projects', kind: 'projects', x: 0, y: 5, w: 6, h: 12 },
        { id: 'today', kind: 'today', x: 6, y: 5, w: 6, h: 12 },
      ]
    : // With autopilot the usage panel has a line more (the limits it stops at).
      [
        { id: 'usage', kind: 'usage', x: 0, y: 0, w: 12, h: 6 },
        { id: 'autopilot', kind: 'autopilot', x: 0, y: 6, w: 5, h: 11 },
        { id: 'projects', kind: 'projects', x: 5, y: 6, w: 3, h: 11 },
        { id: 'today', kind: 'today', x: 8, y: 6, w: 4, h: 11 },
      ];
  return { boxes };
}

const bottom = (b: CockpitBox) => b.y + b.h;

export function overlaps(a: CockpitBox, b: CockpitBox): boolean {
  return a.id !== b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** The box kept to its kind's limits and to the grid. */
export function clampBox(b: CockpitBox): CockpitBox {
  const spec = BOX_SPECS[b.kind];
  const w = Math.min(COLS, Math.max(spec.minW, Math.round(b.w)));
  const h = Math.min(spec.maxH, Math.max(spec.minH, Math.round(b.h)));
  const x = Math.min(COLS - w, Math.max(0, Math.round(b.x)));
  const y = Math.min(MAX_ROWS, Math.max(0, Math.round(b.y)));
  return { ...b, x, y, w, h };
}

const byPosition = (a: CockpitBox, b: CockpitBox) => a.y - b.y || a.x - b.x;

/** Every box floated up as far as it goes without landing on another, top boxes first. The order is kept. */
export function compact(boxes: CockpitBox[]): CockpitBox[] {
  const placed: CockpitBox[] = [];
  const out = new Map<string, CockpitBox>();
  for (const b of [...boxes].sort(byPosition)) {
    let y = b.y;
    while (y > 0 && !placed.some((p) => overlaps({ ...b, y: y - 1 }, p))) y--;
    const next = { ...b, y };
    placed.push(next);
    out.set(b.id, next);
  }
  return boxes.map((b) => out.get(b.id)!);
}

/**
 * No two boxes overlap: the pinned box (the one being moved or resized) keeps its place, and every other box that is
 * in the way goes down below what it lands on, top boxes first. Then everything floats up.
 */
export function settle(boxes: CockpitBox[], pinned?: string): CockpitBox[] {
  const placed: CockpitBox[] = [];
  const out = new Map<string, CockpitBox>();
  const first = boxes.find((b) => b.id === pinned);
  if (first) {
    placed.push(first);
    out.set(first.id, first);
  }
  for (const b of [...boxes].filter((b) => b.id !== pinned).sort(byPosition)) {
    let next = b;
    for (let hit = placed.find((p) => overlaps(next, p)); hit; hit = placed.find((p) => overlaps(next, p))) next = { ...next, y: bottom(hit) };
    placed.push(next);
    out.set(b.id, next);
  }
  return compact(boxes.map((b) => out.get(b.id)!));
}

/**
 * The box with this id moved so its top-left corner is at (x, y), the others making room. A box it lands on trades
 * places with it where that box fits: above it when it is moved down, else where it came from. One that fits neither
 * goes below it.
 */
export function moveBox(boxes: CockpitBox[], id: string, x: number, y: number): CockpitBox[] {
  const from = boxes.find((b) => b.id === id);
  if (!from) return boxes;
  const moved = clampBox({ ...from, x, y });
  let list = boxes.map((b) => (b.id === id ? moved : b));
  const free = (probe: CockpitBox) => probe.y >= 0 && probe.x >= 0 && probe.x + probe.w <= COLS && !list.some((o) => overlaps(probe, o));
  for (const hit of list.filter((b) => overlaps(b, moved))) {
    const above = { ...hit, y: moved.y - hit.h };
    const back = { ...hit, x: Math.min(from.x, COLS - hit.w), y: from.y };
    const to = moved.y > from.y && free(above) ? above : free(back) ? back : null;
    if (to) list = list.map((b) => (b.id === hit.id ? to : b));
  }
  return settle(list, id);
}

/** The box with this id resized (within its limits) from its top-left corner, the others making room. */
export function resizeBox(boxes: CockpitBox[], id: string, w: number, h: number): CockpitBox[] {
  return settle(
    boxes.map((b) => {
      if (b.id !== id) return b;
      // Wider than the columns to its right: it moves left rather than refusing.
      const c = clampBox({ ...b, w, h });
      return { ...c, x: Math.min(b.x, COLS - c.w) };
    }),
    id,
  );
}

/** Where a new box of this size goes: the first gap it fits in, top to bottom and left to right, else the bottom. */
export function freeSpot(boxes: CockpitBox[], w: number, h: number): { x: number; y: number } {
  const end = boxes.reduce((n, b) => Math.max(n, bottom(b)), 0);
  for (let y = 0; y < end; y++) {
    for (let x = 0; x + w <= COLS; x++) {
      const probe: CockpitBox = { id: '\0', kind: 'usage', x, y, w, h };
      if (!boxes.some((b) => overlaps(probe, b))) return { x, y };
    }
  }
  return { x: 0, y: end };
}

/** Whether another box of this kind (with these options) can still be added. */
export function canAdd(boxes: CockpitBox[], kind: BoxKind, opts?: BoxOpts): boolean {
  if (boxes.length >= MAX_BOXES) return false;
  const spec = BOX_SPECS[kind];
  const same = boxes.filter((b) => b.kind === kind);
  if (!spec.multi) return same.length === 0;
  // The same thing twice is no use: one box per account, project or period.
  return !same.some((b) => sameOpts(b.opts, opts, spec));
}

function sameOpts(a: BoxOpts | undefined, b: BoxOpts | undefined, spec: BoxSpec): boolean {
  return (spec.opts ?? []).every((k) => (a?.[k] ?? null) === (b?.[k] ?? null));
}

export function addBox(boxes: CockpitBox[], kind: BoxKind, id: string, opts?: BoxOpts): CockpitBox[] {
  const spec = BOX_SPECS[kind];
  const at = freeSpot(boxes, spec.w, spec.h);
  const box: CockpitBox = { id, kind, ...at, w: spec.w, h: spec.h, ...(opts && Object.keys(opts).length ? { opts } : {}) };
  return settle([...boxes, box], id);
}

export function removeBox(boxes: CockpitBox[], id: string): CockpitBox[] {
  return compact(boxes.filter((b) => b.id !== id));
}

export class LayoutError extends Error {}

const ID = /^[a-z0-9-]{1,40}$/;
const int = (v: unknown, key: string): number => {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new LayoutError(`${key} must be a number`);
  return Math.round(v);
};

/**
 * A layout as sent (PUT /api/cockpit), checked: boxes of known kinds with unique ids, each kept to its limits, at most
 * MAX_BOXES, a kind that can be on the Cockpit once at most once, and then settled so none overlap. Throws LayoutError.
 */
export function parseLayout(raw: unknown): CockpitLayout {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new LayoutError('The layout must be a JSON object');
  const list = (raw as { boxes?: unknown }).boxes;
  if (!Array.isArray(list)) throw new LayoutError('The layout needs a list of boxes');
  if (list.length > MAX_BOXES) throw new LayoutError(`The Cockpit holds at most ${MAX_BOXES} boxes`);
  const seen = new Set<string>();
  const boxes: CockpitBox[] = [];
  for (const [i, v] of list.entries()) {
    if (!v || typeof v !== 'object') throw new LayoutError(`Box ${i + 1} must be an object`);
    const o = v as Record<string, unknown>;
    if (typeof o.id !== 'string' || !ID.test(o.id)) throw new LayoutError(`Box ${i + 1} needs an id of up to 40 lowercase letters, digits and dashes`);
    if (seen.has(o.id)) throw new LayoutError(`Two boxes have the id ${o.id}`);
    if (!BOX_KINDS.includes(o.kind as BoxKind)) throw new LayoutError(`Box ${o.id} is of an unknown kind`);
    const kind = o.kind as BoxKind;
    const spec = BOX_SPECS[kind];
    if (!spec.multi && boxes.some((b) => b.kind === kind)) throw new LayoutError(`Only one ${kind} box can be on the Cockpit`);
    const opts = parseOpts(o.opts, spec, o.id);
    seen.add(o.id);
    boxes.push(clampBox({ id: o.id, kind, x: int(o.x, `Box ${o.id}'s x`), y: int(o.y, `Box ${o.id}'s y`), w: int(o.w, `Box ${o.id}'s w`), h: int(o.h, `Box ${o.id}'s h`), ...(opts && { opts }) }));
  }
  return { boxes: settle(boxes) };
}

function parseOpts(v: unknown, spec: BoxSpec, id: string): BoxOpts | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new LayoutError(`Box ${id}'s options must be an object`);
  const o = v as Record<string, unknown>;
  const out: BoxOpts = {};
  const allowed = new Set<string>(spec.opts ?? []);
  for (const k of Object.keys(o)) if (!allowed.has(k)) throw new LayoutError(`Box ${id} takes no option ${k}`);
  if (o.provider !== undefined) {
    if (!PROVIDERS.includes(o.provider as Provider)) throw new LayoutError(`Box ${id}'s provider must be ${PROVIDERS.join(', ')}`);
    out.provider = o.provider as Provider;
  }
  if (o.projectId !== undefined) {
    if (!Number.isInteger(o.projectId) || (o.projectId as number) < 1) throw new LayoutError(`Box ${id}'s project must be a project id`);
    out.projectId = o.projectId as number;
  }
  if (o.period !== undefined) {
    if (!PERIODS.includes(o.period as never)) throw new LayoutError(`Box ${id}'s period must be ${PERIODS.join(' or ')}`);
    out.period = o.period as BoxOpts['period'];
  }
  if (o.measure !== undefined) {
    if (!MEASURES.includes(o.measure as never)) throw new LayoutError(`Box ${id}'s measure must be ${MEASURES.join(' or ')}`);
    out.measure = o.measure as BoxOpts['measure'];
  }
  return Object.keys(out).length ? out : undefined;
}
