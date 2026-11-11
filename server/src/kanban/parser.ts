// Lossless parser/serializer for Obsidian Kanban plugin boards and plain Markdown task lists.
//
// A board file looks like:
//   ---\n\nkanban-plugin: board\n\n---\n\n## Lane\n\n- [ ] Card\n\tmore text\n\n\n## Done\n\n**Complete**\n- [x] Old\n\n%% kanban:settings ... %%
// A plain list is any other Markdown file: "## Section" headings with bullets ("- task", "* task",
// "- [ ] task") under them. Every section of it is work to do, top to bottom, except sections named like
// a board lane (Doing, Blocked, Testing, Done, Backlog, Icebox): those are Clauto's, added at the end of
// the file when a task first goes there. Bullets above the first heading count too. Its ids and notes
// are HTML comments, which GitHub, VS Code and Obsidian all hide.
// Everything that isn't a lane heading or a card is kept verbatim, so
// serialize(parse(text)) === text for any input.

import { LANES, type CardView, type LaneName } from '../../../shared/types.ts';

export interface CardItem {
  kind: 'card';
  lines: string[];
  /** On a plain list: its id and notes are written as HTML comments. */
  plain?: boolean;
}
export interface RawItem {
  kind: 'raw';
  line: string;
}
export type Item = CardItem | RawItem;

export interface Lane {
  /** The "## Name" line; null for the part of a plain list above its first heading. */
  heading: string | null;
  name: string;
  items: Item[];
}

export interface Board {
  preamble: string[];
  lanes: Lane[];
  trailer: string[];
  crlf: boolean;
  /** A plain Markdown task list rather than an Obsidian Kanban board. */
  plain: boolean;
}

/** A card on an Obsidian board. */
const KANBAN_CARD_RE = /^- \[(.)\] ?(.*)$/;
/** A card on either: any top-level bullet, with or without a checkbox ("- [a](url)" is a link, not a checkbox). */
const CARD_RE = /^[-*+] (?:\[(.)\](?!\() ?)?(.*)$/;
const RULE_RE = /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;
const HEADING_RE = /^##\s+(.*?)\s*$/;
const ID_RE = /\s*(?:%%clauto:([a-z0-9]+)%%|<!--\s*clauto:([a-z0-9]+)(?:\s+§\s*(.*?))?\s*-->)/;
const TRAILER_RE = /^(%% kanban:settings|\*\*\*\s*$)/;
export const NOTE_PREFIX = '↳ ';

/** The lane autopilot takes cards from. On a plain list it is every section that isn't one of Clauto's. */
export const QUEUE = 'This week';

/**
 * An Obsidian Kanban board says so in its front matter or carries the plugin's settings, and one Clauto
 * has worked on has its %%clauto:…%% ids. Any other file is a plain list.
 */
export function isKanbanText(text: string): boolean {
  return /^---\r?\n(?:(?!---\r?\n).*\n)*?kanban-plugin:/.test(text) || /^%% kanban:settings|%%clauto:[a-z0-9]+%%/m.test(text);
}

export function parseBoard(text: string): Board {
  const lines = text.split('\n');
  const crlf = lines.length > 1 && lines[0].endsWith('\r');
  const plain = !isKanbanText(text);
  const board: Board = { preamble: [], lanes: [], trailer: [], crlf, plain };
  let lane: Lane | null = null;
  let card: CardItem | null = null;
  let fence = false;
  let i = 0;
  if (plain) {
    // Front matter stays as it is (a YAML list in it is no task); everything after it belongs to the top part.
    if (/^---\r?$/.test(lines[0])) {
      const end = lines.findIndex((l, k) => k > 0 && /^(---|\.\.\.)\r?$/.test(l));
      if (end > 0) i = end + 1;
    }
    board.preamble = lines.slice(0, i);
    lane = { heading: null, name: '', items: [] };
    board.lanes.push(lane);
  }
  for (; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\r$/, '');
    if (!plain && TRAILER_RE.test(line) && (lane || board.preamble.some((l) => /kanban-plugin/.test(l)))) break;
    // In a code block of a plain list nothing is a heading or a task, though it may be a card's indented text.
    const fenceLine = plain && FENCE_RE.test(line);
    const fenced = fence || fenceLine;
    if (fenceLine) fence = !fence;
    const h = fenced ? null : HEADING_RE.exec(line);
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
    if (!fenced && (plain ? CARD_RE.test(line) && !RULE_RE.test(line) : KANBAN_CARD_RE.test(line))) {
      card = { kind: 'card', lines: [raw], ...(plain && { plain }) };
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
    if (lane.heading !== null) out.push(lane.heading);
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
  const m = ID_RE.exec(card.lines[0]);
  return m?.[1] ?? m?.[2] ?? null;
}

/** On a plain list, the section a card was taken from while it is in one of Clauto's sections. */
export function cardOrigin(card: CardItem): string | null {
  return ID_RE.exec(card.lines[0])?.[3]?.trim() || null;
}

/** Ticked: any mark in its checkbox. A bullet without one is open. */
export function cardChecked(card: CardItem): boolean {
  const m = CARD_RE.exec(strip(card.lines[0]));
  return !!m?.[1] && m[1] !== ' ';
}

export function cardTitle(card: CardItem): string {
  const m = CARD_RE.exec(strip(card.lines[0]));
  return dropComments((m?.[2] ?? '').replace(ID_RE, '')).trim();
}

/** Remove `<!-- … -->` and `%% … %%` comments (they may span lines); an unterminated one hides the rest. */
function dropComments(text: string) {
  return text.replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/%%[\s\S]*?(?:%%|$)/g, '');
}

export function cardBody(card: CardItem): string {
  const out: string[] = [];
  let run: string[] = [];
  // Lines that were only a comment vanish; blank lines the user wrote stay.
  const keep = (lines: string[]) => {
    if (!lines.length) return [];
    const text = lines.join('\n');
    const cleaned = dropComments(text).split('\n');
    const before = text.split('\n');
    // Same line count only when no comment spanned lines; otherwise filter what became blank.
    return cleaned.length === before.length ? cleaned.filter((l, i) => l.trim() || !before[i].trim()) : cleaned.filter((l) => l.trim());
  };
  for (const raw of card.lines.slice(1)) {
    const l = strip(raw).replace(/^(\t| {1,4})/, '');
    const note = /^(?:%% (↳ .*?) %%|<!-- (↳ .*?) -->)$/.exec(l);
    if (note) {
      out.push(...keep(run));
      run = [];
      // Clauto's own history stays available to retry prompts, without its comment syntax.
      out.push(note[1] ?? note[2]);
    } else run.push(l);
  }
  out.push(...keep(run));
  return out.join('\n');
}

export function cardView(card: CardItem): CardView {
  return { id: cardId(card), title: cardTitle(card), body: cardBody(card), checked: cardChecked(card) };
}

export function setCardId(card: CardItem, id: string) {
  writeMarker(card, id, cardOrigin(card));
}

/** Remember (or with null, forget) the plain-list section a card came from, so a requeue puts it back there. */
export function setCardOrigin(card: CardItem, section: string | null) {
  const id = cardId(card);
  if (card.plain && id) writeMarker(card, id, section);
}

function writeMarker(card: CardItem, id: string, origin: string | null) {
  const cr = card.lines[0].endsWith('\r') ? '\r' : '';
  const from = origin?.replace(/-->|\s+/g, ' ').trim();
  const marker = card.plain ? `<!-- clauto:${id}${from ? ` § ${from}` : ''} -->` : `%%clauto:${id}%%`;
  card.lines[0] = strip(card.lines[0]).replace(ID_RE, '') + ' ' + marker + cr;
}

export function setChecked(card: CardItem, checked: boolean) {
  const line = card.lines[0];
  if (/^[-*+] \[.\](?!\()/.test(line)) card.lines[0] = line.replace(/^([-*+]) \[.\]/, `$1 [${checked ? 'x' : ' '}]`);
  // A plain bullet gets a ticked box once it's done.
  else if (checked) card.lines[0] = line.replace(/^([-*+]) /, '$1 [x] ');
}

/** The indent used for continuation lines: whatever the file already uses; else a tab on a board, two spaces on a plain list. */
export function detectIndent(b: Board): string {
  for (const lane of b.lanes)
    for (const item of lane.items)
      if (item.kind === 'card') {
        const m = /^(\t| +)/.exec(strip(item.lines.slice(1).find((l) => /\S/.test(l)) ?? ''));
        if (m) return m[1];
      }
  return b.plain ? '  ' : '\t';
}

export function appendNote(b: Board, card: CardItem, text: string) {
  const oneLine = text.replace(/\s*\n\s*/g, ' · ').trim();
  // A note cannot close its own comment, even when it quotes card text.
  const note = b.plain
    ? '<!-- ' + NOTE_PREFIX + oneLine.replace(/--(?=>)/g, '- -') + ' -->'
    : '%% ' + NOTE_PREFIX + oneLine.replace(/%{2,}/g, (s) => s.split('').join(' ')) + ' %%';
  card.lines.push(detectIndent(b) + note + (b.crlf ? '\r' : ''));
}

const NOTE_LINE_RE = /^(?:%% (↳ .*?) %%|<!-- (↳ .*?) -->)$/;
const COMMENT_RE = /<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/g;
const BODY_INDENT_RE = /^(\t| {1,4})/;

/** Why `title` can't be a card's title, or null. A title is one line and may not hold what would end or hide part of it. */
export function titleProblem(title: string): string | null {
  if (!title) return 'A card needs a title';
  if (title.includes('%%') || title.includes('-->') || title.includes('<!--')) return 'A card title cannot contain "%%", "<!--" or "-->"';
  return null;
}

/**
 * Replace a card's title and body (the body as cardView shows it) in place. What the view doesn't edit stays:
 * the checkbox, the Clauto id, the comments the view hides, and Clauto's history lines (`↳`), which keep their
 * order and, as the body shows them, their place among its text. A body that is unchanged leaves the lines as they were.
 */
export function editCardText(b: Board, card: CardItem, title: string, body: string) {
  const cr = b.crlf ? '\r' : '';
  if (cardTitle(card) !== title) {
    const first = strip(card.lines[0]);
    const prefix = /^[-*+] (?:\[.\](?!\() ?)?/.exec(first)?.[0] ?? '- [ ] ';
    const marker = ID_RE.exec(first)?.[0].trim();
    const rest = first.slice(prefix.length).replace(ID_RE, '');
    // Comments in the title line aren't part of the title: they stay after it.
    const hidden = (rest.match(COMMENT_RE) ?? []).map((c) => c.trim());
    card.lines[0] = [prefix + title, ...hidden, ...(marker ? [marker] : [])].join(' ') + cr;
  }
  const wanted = body.replace(/\r\n?/g, '\n');
  if (wanted === cardBody(card)) return;

  const indent = detectIndent(b);
  const notes: { text: string; raw: string }[] = [];
  const comments: string[] = [];
  const texts = new Map<string, string[]>();
  let run: string[] = [];
  const endRun = () => {
    // Comments the view hides, whole (they may span lines).
    for (const c of run.join('\n').match(COMMENT_RE) ?? []) comments.push(...c.split('\n').map((l) => indent + l.replace(/\s+$/, '') + cr));
    run = [];
  };
  for (const raw of card.lines.slice(1)) {
    const l = strip(raw).replace(BODY_INDENT_RE, '');
    const note = NOTE_LINE_RE.exec(l);
    if (note) {
      endRun();
      notes.push({ text: note[1] ?? note[2], raw });
    } else {
      run.push(l);
      texts.set(l, [...(texts.get(l) ?? []), raw]);
    }
  }
  endRun();

  const out: string[] = [];
  let kept = false;
  const keepComments = () => {
    if (!kept) out.push(...comments);
    kept = true;
  };
  for (const line of wanted.split('\n')) {
    if (line.startsWith(NOTE_PREFIX)) {
      const at = notes.findIndex((n) => n.text === line.trimEnd());
      if (at >= 0) {
        keepComments();
        out.push(notes.splice(at, 1)[0].raw);
      }
      continue;
    }
    // A line that is as it was keeps its own indentation.
    const same = texts.get(line)?.shift();
    out.push(same ?? (line.trim() ? indent + line.replace(/\s+$/, '') + cr : cr));
  }
  keepComments();
  out.push(...notes.map((n) => n.raw));
  while (out.length && !strip(out[0]).trim()) out.shift();
  while (out.length && !strip(out[out.length - 1]).trim()) out.pop();
  card.lines.splice(1, card.lines.length - 1, ...out);
}

/** Add `text` to the end of a card, after its history lines, as body text. */
export function appendBody(b: Board, card: CardItem, text: string) {
  const indent = detectIndent(b);
  const cr = b.crlf ? '\r' : '';
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => (l.trim() ? indent + l.replace(/\s+$/, '') + cr : cr));
  while (lines.length && !strip(lines[0]).trim()) lines.shift();
  while (lines.length && !strip(lines[lines.length - 1]).trim()) lines.pop();
  card.lines.push(...lines);
}

/** A new, unticked card for `b` with its Clauto id. */
export function newCard(b: Board, title: string, id: string): CardItem {
  const card: CardItem = { kind: 'card', lines: [`- [ ] ${title}${b.crlf ? '\r' : ''}`], ...(b.plain && { plain: true }) };
  setCardId(card, id);
  return card;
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

/** Lanes a plain list keeps for Clauto's own bookkeeping: every other section of it is work to do. */
const OWN_LANES = new Set<string>(LANES.filter((n) => n !== QUEUE).map(laneKey));

/** Is `lane` where autopilot takes cards from? */
export function isQueue(b: Board, lane: Lane): boolean {
  return b.plain ? !OWN_LANES.has(laneKey(lane.name)) : laneKey(lane.name) === laneKey(QUEUE);
}

/**
 * The lane a card counts as being in. On a board, the lane it's in. On a plain list every work
 * section is This week, and a task ticked off where it stands is Done.
 */
export function cardLane(b: Board, lane: Lane, card: CardItem): string {
  if (!b.plain || !isQueue(b, lane)) return lane.name;
  return cardChecked(card) ? 'Done' : QUEUE;
}

/** The cards in lane `name`, in order. On a plain list This week is every open task of every work section, top to bottom. */
export function laneCards(b: Board, name: string): CardItem[] {
  if (b.plain && laneKey(name) === laneKey(QUEUE)) return b.lanes.filter((l) => isQueue(b, l)).flatMap((l) => cards(l).filter((c) => !cardChecked(c)));
  const lane = findLane(b, name);
  return lane ? cards(lane) : [];
}

/** The section a plain-list card is in or, while it's in one of Clauto's sections, the one it came from. */
export function cardSection(b: Board, lane: Lane, card: CardItem): string | undefined {
  if (!b.plain) return undefined;
  return (isQueue(b, lane) ? lane.name : cardOrigin(card)) || undefined;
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
  if (b.plain) return movePlain(b, found.lane, found.card, toLane);
  const target = findLane(b, toLane);
  if (!target) throw new Error(`lane "${toLane}" not found on board`);
  if (found.lane === target) return { from: found.lane.name, to: target.name };
  removeCard(found.lane, found.card);
  setChecked(found.card, isCompleteLane(target));
  insertCardTop(target, found.card);
  return { from: found.lane.name, to: target.name };
}

/**
 * A move on a plain list. To This week, a task goes back to the top of the section it came from;
 * to any other lane, to that section at the end of the file, which is added when it isn't there yet.
 */
export function movePlain(b: Board, lane: Lane, card: CardItem, toLane: string): { from: string; to: string } {
  const from = cardLane(b, lane, card);
  const requeue = laneKey(toLane) === laneKey(QUEUE);
  const to = requeue ? QUEUE : (findLane(b, toLane)?.name ?? toLane);
  if (laneKey(from) === laneKey(to)) return { from, to };
  if (requeue && isQueue(b, lane)) {
    // Ticked off where it stands: it is open again in the same place.
    setChecked(card, false);
    return { from, to };
  }
  const target = requeue ? queueLane(b, cardOrigin(card)) : ownLane(b, to);
  if (isQueue(b, lane)) setCardOrigin(card, lane.name);
  removeCard(lane, card);
  setChecked(card, laneKey(to) === 'done');
  if (requeue) setCardOrigin(card, null);
  insertCardTop(target, card);
  return { from, to };
}

/**
 * Move a plain list's ticked tasks out of its work sections into Done, keeping their order, above
 * whatever Done already holds. For when a list is first connected. Returns how many moved.
 */
export function collectDone(b: Board): number {
  if (!b.plain) return 0;
  const done = b.lanes.filter((l) => isQueue(b, l)).flatMap((lane) => cards(lane).filter(cardChecked).map((card) => ({ lane, card })));
  if (!done.length) return 0;
  const target = ownLane(b, 'Done');
  for (const { lane, card } of done.reverse()) {
    removeCard(lane, card);
    insertCardTop(target, card);
  }
  return done.length;
}

/** The work section a requeued task goes to: the one it came from if it's still there, else the first one. */
export function queueLane(b: Board, origin: string | null): Lane {
  const work = b.lanes.filter((l) => isQueue(b, l));
  const back = origin && work.find((l) => l.heading !== null && laneKey(l.name) === laneKey(origin));
  if (back) return back;
  const first = work.find((l) => l.heading !== null) ?? work.find((l) => cards(l).length);
  if (first) return first;
  // No work section left: a To do section goes in before Clauto's sections.
  return insertLane(b, 'To do', b.lanes.findIndex((l) => !isQueue(b, l)));
}

/** One of Clauto's sections of a plain list, added among the ones that end the file (in lane order) when it isn't there yet. */
export function ownLane(b: Board, name: string): Lane {
  const have = findLane(b, name);
  if (have) return have;
  const order = (n: string) => LANES.findIndex((l) => laneKey(l) === laneKey(n));
  let at = b.lanes.length;
  while (at > 0 && !isQueue(b, b.lanes[at - 1])) at--;
  while (at < b.lanes.length && order(b.lanes[at].name) < order(name)) at++;
  return insertLane(b, name, at);
}

/** Add an empty "## name" section at index `at` (-1: the end) of a plain list, with a blank line before and after it. */
function insertLane(b: Board, name: string, at: number): Lane {
  const cr = b.crlf ? '\r' : '';
  const raw = (line: string): RawItem => ({ kind: 'raw', line });
  if (at < 0) at = b.lanes.length;
  const lane: Lane = { heading: `## ${name}${cr}`, name, items: [raw(cr), raw(cr)] };
  const prev = b.lanes[at - 1];
  if (prev && (prev.heading !== null || prev.items.length)) {
    // At the end of the file, its final newline moves down to the new section.
    const last = prev.items.at(-1);
    if (at === b.lanes.length && last?.kind === 'raw' && last.line === '') {
      prev.items.pop();
      lane.items[1] = raw('');
    }
    const end = prev.items.at(-1);
    if (!(end?.kind === 'raw' && strip(end.line).trim() === '')) prev.items.push(raw(cr));
  }
  b.lanes.splice(at, 0, lane);
  return lane;
}

export function missingLanes(b: Board): LaneName[] {
  // A plain list gets Clauto's sections when a task first goes there.
  if (b.plain) return [];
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

/** A plain Markdown task list for new projects that don't use Obsidian Kanban: no front matter or plugin settings. */
export function newListText(): string {
  return '# Tasks\n\n<!-- Add tasks as "- task" bullets under a ## section. Indented lines under a task are its details. -->\n\n## To do\n\n';
}

/** Stable key for diffing: the Clauto id if present, otherwise the title. Lanes are cardLane()'s: tidying a plain list's sections isn't a move. */
export function snapshot(b: Board): Map<string, { lane: string; title: string; id: string | null }> {
  const map = new Map<string, { lane: string; title: string; id: string | null }>();
  for (const lane of b.lanes)
    for (const card of cards(lane)) {
      const id = cardId(card);
      const title = cardTitle(card);
      let key = id ? `id:${id}` : `t:${title}`;
      for (let n = 2; map.has(key); n++) key = `${id ? `id:${id}` : `t:${title}`}#${n}`;
      map.set(key, { lane: cardLane(b, lane, card), title, id });
    }
  return map;
}
