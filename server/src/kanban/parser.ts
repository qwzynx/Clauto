// Lossless parser/serializer for Obsidian Kanban plugin boards.
//
// A board file looks like:
//   ---\n\nkanban-plugin: board\n\n---\n\n## Lane\n\n- [ ] Card\n\tmore text\n\n\n## Done\n\n**Complete**\n- [x] Old\n\n%% kanban:settings ... %%
// Everything that isn't a lane heading or a card is kept verbatim, so
// serialize(parse(text)) === text for any input.

import { LANES, type CardView, type LaneName } from '../../../shared/types.ts';

export interface CardItem {
  kind: 'card';
  lines: string[];
}
export interface RawItem {
  kind: 'raw';
  line: string;
}
export type Item = CardItem | RawItem;

export interface Lane {
  heading: string;
  name: string;
  items: Item[];
}

export interface Board {
  preamble: string[];
  lanes: Lane[];
  trailer: string[];
  crlf: boolean;
}

const CARD_RE = /^- \[(.)\] ?(.*)$/;
const HEADING_RE = /^##\s+(.*?)\s*$/;
const ID_RE = /\s*%%clauto:([a-z0-9]+)%%/;
const TRAILER_RE = /^(%% kanban:settings|\*\*\*\s*$)/;
export const NOTE_PREFIX = '↳ ';

export function parseBoard(text: string): Board {
  const lines = text.split('\n');
  const crlf = lines.length > 1 && lines[0].endsWith('\r');
  const board: Board = { preamble: [], lanes: [], trailer: [], crlf };
  let lane: Lane | null = null;
  let card: CardItem | null = null;
  let i = 0;
  for (; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\r$/, '');
    if (TRAILER_RE.test(line) && (lane || board.preamble.some((l) => /kanban-plugin/.test(l)))) break;
    const h = HEADING_RE.exec(line);
    if (h) {
      lane = { heading: raw, name: h[1], items: [] };
      board.lanes.push(lane);
      card = null;
      continue;
    }
    if (!lane) {
      board.preamble.push(raw);
      continue;
    }
    if (CARD_RE.test(line)) {
      card = { kind: 'card', lines: [raw] };
      lane.items.push(card);
    } else if (card && /^\s+\S/.test(line)) {
      card.lines.push(raw);
    } else if (card && /^\s*$/.test(line) && continues(lines, i)) {
      // A blank line between paragraphs of one card (the next text is still indented): it stays inside the card.
      card.lines.push(raw);
    } else {
      card = null;
      lane.items.push({ kind: 'raw', line: raw });
    }
  }
  board.trailer = lines.slice(i);
  return board;
}

/** After the blank line at `at`, does the next non-blank line carry on the card, as indented text? */
function continues(lines: string[], at: number): boolean {
  for (let j = at + 1; j < lines.length; j++) {
    const line = lines[j].replace(/\r$/, '');
    if (/^\s*$/.test(line)) continue;
    return /^\s+\S/.test(line);
  }
  return false;
}

export function serializeBoard(b: Board): string {
  const out: string[] = [...b.preamble];
  for (const lane of b.lanes) {
    out.push(lane.heading);
    for (const item of lane.items) {
      if (item.kind === 'card') out.push(...item.lines);
      else out.push(item.line);
    }
  }
  out.push(...b.trailer);
  return out.join('\n');
}

// --- card helpers ---

function strip(line: string) {
  return line.replace(/\r$/, '');
}

export function cardId(card: CardItem): string | null {
  return ID_RE.exec(card.lines[0])?.[1] ?? null;
}

export function cardChecked(card: CardItem): boolean {
  const m = CARD_RE.exec(strip(card.lines[0]));
  return !!m && m[1] !== ' ';
}

export function cardTitle(card: CardItem): string {
  const m = CARD_RE.exec(strip(card.lines[0]));
  return (m?.[2] ?? '').replace(ID_RE, '').trim();
}

export function cardBody(card: CardItem): string {
  return card.lines
    .slice(1)
    // Keep history available to retry prompts without exposing comment syntax.
    .map((l) => strip(l).replace(/^(\t| {1,4})/, '').replace(/^%% (↳ .*?) %%$/, '$1'))
    .join('\n');
}

export function cardView(card: CardItem): CardView {
  return { id: cardId(card), title: cardTitle(card), body: cardBody(card), checked: cardChecked(card) };
}

export function setCardId(card: CardItem, id: string) {
  const cr = card.lines[0].endsWith('\r') ? '\r' : '';
  card.lines[0] = strip(card.lines[0]).replace(ID_RE, '') + ` %%clauto:${id}%%` + cr;
}

export function setChecked(card: CardItem, checked: boolean) {
  card.lines[0] = card.lines[0].replace(/^- \[.\]/, checked ? '- [x]' : '- [ ]');
}

/** The indent used for continuation lines: whatever the file already uses, tab otherwise. */
export function detectIndent(b: Board): string {
  for (const lane of b.lanes)
    for (const item of lane.items)
      if (item.kind === 'card') {
        const m = /^(\t| +)/.exec(strip(item.lines.slice(1).find((l) => /\S/.test(l)) ?? ''));
        if (m) return m[1];
      }
  return '\t';
}

export function appendNote(b: Board, card: CardItem, text: string) {
  // A note cannot close its own Obsidian comment, even when it quotes card text.
  const oneLine = text.replace(/\s*\n\s*/g, ' · ').replace(/%{2,}/g, (s) => s.split('').join(' ')).trim();
  card.lines.push(detectIndent(b) + '%% ' + NOTE_PREFIX + oneLine + ' %%' + (b.crlf ? '\r' : ''));
}

// --- lane helpers ---

export function laneKey(name: string) {
  return name.trim().toLowerCase();
}

export function findLane(b: Board, name: string): Lane | undefined {
  return b.lanes.find((l) => laneKey(l.name) === laneKey(name));
}

export function isCompleteLane(lane: Lane): boolean {
  return lane.items.some((it) => it.kind === 'raw' && strip(it.line).trim() === '**Complete**');
}

export function cards(lane: Lane): CardItem[] {
  return lane.items.filter((it): it is CardItem => it.kind === 'card');
}

export function findCard(b: Board, id: string): { lane: Lane; card: CardItem } | null {
  for (const lane of b.lanes) for (const card of cards(lane)) if (cardId(card) === id) return { lane, card };
  return null;
}

export function removeCard(lane: Lane, card: CardItem) {
  const i = lane.items.indexOf(card);
  if (i >= 0) lane.items.splice(i, 1);
}

/** Put a card at the top of a lane, keeping blank lines and the **Complete** marker in place. */
export function insertCardTop(lane: Lane, card: CardItem) {
  const first = lane.items.findIndex((it) => it.kind === 'card');
  if (first >= 0) {
    lane.items.splice(first, 0, card);
    return;
  }
  let lastMarker = -1;
  lane.items.forEach((it, i) => {
    if (it.kind === 'raw' && strip(it.line).trim() !== '') lastMarker = i;
  });
  if (lastMarker >= 0) lane.items.splice(lastMarker + 1, 0, card);
  else if (lane.items.length > 0) lane.items.splice(1, 0, card);
  else lane.items.push({ kind: 'raw', line: '' }, card, { kind: 'raw', line: '' }, { kind: 'raw', line: '' });
}

/** Put a card at the bottom of a lane, right after its last card. */
export function insertCardBottom(lane: Lane, card: CardItem) {
  const last = lane.items.findLastIndex((it) => it.kind === 'card');
  if (last >= 0) lane.items.splice(last + 1, 0, card);
  else insertCardTop(lane, card);
}

export function moveCard(b: Board, id: string, toLane: string): { from: string; to: string } {
  const found = findCard(b, id);
  if (!found) throw new Error(`card ${id} not found on board`);
  const target = findLane(b, toLane);
  if (!target) throw new Error(`lane "${toLane}" not found on board`);
  if (found.lane === target) return { from: found.lane.name, to: target.name };
  removeCard(found.lane, found.card);
  setChecked(found.card, isCompleteLane(target));
  insertCardTop(target, found.card);
  return { from: found.lane.name, to: target.name };
}

export function missingLanes(b: Board): LaneName[] {
  return LANES.filter((name) => !findLane(b, name));
}

/** Add any of the standard lanes that are missing, in the standard order. */
export function addMissingLanes(b: Board) {
  const blank = (): RawItem => ({ kind: 'raw', line: b.crlf ? '\r' : '' });
  for (const name of missingLanes(b)) {
    const lane: Lane = { heading: `## ${name}${b.crlf ? '\r' : ''}`, name, items: [blank(), blank(), blank()] };
    if (name === 'Done') lane.items.splice(1, 0, { kind: 'raw', line: '**Complete**' + (b.crlf ? '\r' : '') });
    // Insert after the closest existing lane that comes before it in LANES order.
    const order = LANES.indexOf(name);
    let at = 0;
    b.lanes.forEach((l, i) => {
      const o = LANES.findIndex((n) => laneKey(n) === laneKey(l.name));
      if (o >= 0 && o < order) at = i + 1;
    });
    b.lanes.splice(at, 0, lane);
  }
}

/** Kanban plugin settings for new boards, from the "Project Board" Obsidian template. */
const BOARD_SETTINGS = {
  'kanban-plugin': 'board',
  'show-checkboxes': false,
  'date-format': 'YYYY-MM-DD',
  'date-display-format': 'MMM D',
  'link-date-to-daily-note': true,
  'archive-with-date': true,
  'max-archive-size': -1,
  'lane-width': 260,
  'show-relative-date': true,
};

export function newBoardText(): string {
  const lanes = LANES.map((n) => `## ${n}\n\n${n === 'Done' ? '**Complete**\n\n' : ''}\n\n`).join('');
  return `---\n\nkanban-plugin: board\n\n---\n\n${lanes}\n%% kanban:settings\n\`\`\`\n${JSON.stringify(BOARD_SETTINGS)}\n\`\`\`\n%%`;
}

/** Stable key for diffing: the Clauto id if present, otherwise the title. */
export function snapshot(b: Board): Map<string, { lane: string; title: string; id: string | null }> {
  const map = new Map<string, { lane: string; title: string; id: string | null }>();
  for (const lane of b.lanes)
    for (const card of cards(lane)) {
      const id = cardId(card);
      const title = cardTitle(card);
      let key = id ? `id:${id}` : `t:${title}`;
      for (let n = 2; map.has(key); n++) key = `${id ? `id:${id}` : `t:${title}`}#${n}`;
      map.set(key, { lane: lane.name, title, id });
    }
  return map;
}
