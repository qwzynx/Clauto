/**
 * How big a kanban card is, 0 (a typo) .. 1 (a big change). A card names a whole piece of work in a
 * line or two, so it is read as work, not as a prompt: those few words would count as trivial there.
 * What the card asks for sets where it starts (its first verb, or a heavy word anywhere in its title);
 * detail, steps, files, a wide reach and linked notes push it up, and "just" or "only" pull it down.
 */
export type Intent = 'mechanical' | 'light' | 'fix' | 'other' | 'feature' | 'heavy';

const BASE: Record<Intent, number> = { mechanical: 0.04, light: 0.1, fix: 0.32, other: 0.36, feature: 0.42, heavy: 0.5 };

/** Wording that makes a change hard, wherever it sits in the title. */
const HEAVY = /\b(refactor\w*|migrat\w*|rewrit\w*|rewrote|redesign\w*|rework\w*|overhaul\w*|revamp\w*|integrat\w*|optimi[sz]\w*|security|architect\w*|race conditions?|from scratch)\b/gi;
const MECHANICAL_VERB = /^(rename[sd]?|renaming|bump(?:s|ed|ing)?|reword\w*|rephrase\w*|tweak\w*|reformat\w*|format(?:ting)?|lint(?:ing)?|typos?|spell-?check\w*)\b/;
const BUMP_OBJECT = /^(?:update|upgrade|bump|refresh)\s+(?:the\s+)?(?:\w+\s+)?(?:version|docs?|documentation|readme|deps|dependencies|changelog|copyright|license|lockfile)\b/;
/** A light verb on a mechanical object ("add comments to the parser", "fix typo"); "comment support" is a feature, so the object has to end there. */
const filler = (extra = '') => `(?:(?:a|an|the|some|more|few|small|minor|missing|spelling|obvious|inline|code${extra})\\s+)*`;
const OBJECT_END = '(?=\\s*$|\\s*[.,;:!?)]|\\s+(?:to|in|on|for|of|from|at|across|throughout|everywhere|about|and|that|so|where|which)\\b)';
const MECHANICAL_OBJECT = new RegExp(`^(?:add|fix|correct|update|remove|delete|tidy|clean(?:\\s+up)?|change)\\s+${filler()}(?:typos?|comments?|renam(?:e|ing)s?)${OBJECT_END}`);
const LIGHT_VERB = /^(document(?:s|ed|ing)?|explain\w*|describe\w*|summari[sz]e\w*)\b/;
const LIGHT_OBJECT = new RegExp(
  `^(?:add|write|create|expand|improve|extend|update)\\s+${filler('|new|unit|integration|e2e|basic|doc')}(?:tests?|specs?|test cases?|test coverage|docs?|documentation|docstrings?|jsdoc|readme)${OBJECT_END}`,
);
const FIX_VERB = /^(fix(?:es|ed|ing)?|debug\w*|resolve[sd]?|patch(?:es|ed|ing)?|repair\w*|correct\w*)\b/;
const FIX_WORD = /\b(bugs?|crash(?:es|ed|ing)?|regressions?|broken|breaks|fails|failing|errors?|exceptions?|freezes|hangs?|leaks?)\b/;
const FEATURE_VERB = /^(add(?:s|ed|ing)?|implement\w*|build(?:s|ing)?|support(?:s|ed|ing)?|enabl\w+|allow(?:s|ed|ing)?|creat(?:e|es|ed|ing)|introduc\w+|provid(?:e|es|ing)|expos(?:e|es|ing))\b/;

const FILE_EXT = 'ts|tsx|js|jsx|mjs|cjs|py|rs|go|svelte|vue|java|kt|swift|rb|php|c|cc|cpp|h|cs|md|json|css|scss|html|sql|toml|yaml|yml|sh|ps1|lock|txt|env|xml|gradle';
const FILE_REF = new RegExp(`(?<![\\w@/.-])(?:\\.{0,2}/)?[\\w.-]+(?:/[\\w.-]+)*\\.(?:${FILE_EXT})\\b`, 'gi');
const DIR_REF = /(?<![\w@/.:-])(?:\.{0,2}\/)?(?:(?:src|lib|app|apps|server|web|client|test|tests|docs|packages|components|scripts|public|assets|dist|bin|cmd|pkg|internal|api|routes|pages|shared|utils|styles|templates)\/[\w.-]+(?:\/[\w.-]+)*|[\w.-]+(?:\/[\w.-]+)*\/)/gi;
const MODAL = /\b(should|must|needs? to|ensure|make sure)\b/gi;
/** A change that reaches into many parts of the code: "everywhere", "across the app", "affects multiple screens". */
const GLOBAL = /\b(everywhere|throughout|across|every\s+\w+|all\s+\w+s|entire|codebase|multiple|several|various|(?:app|site|project|repo|system)-?wide|cross-cutting|(?:other|different|many)\s+(?:parts|places|pages|screens|views|modules|components|areas|files|features))\b/i;
const NARROW = /\b(just|only|single|one[- ]line(?:r)?|small|quick|minor|tiny|simple)\b/gi;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const round2 = (n: number) => Math.round(n * 100) / 100;

/** What a card's title asks for, from its first verb (or the words after a "Prefix:") and any heavy word in it. */
function intentOf(title: string): Intent {
  // Leading "[marker]" tags and list marks aren't part of the sentence.
  const head = title.toLowerCase().replace(/^(?:[-*+]\s*(?:\[.\]\s*)?|\[[^\]]*\]\s*)+/, '').trim();
  const colon = /^([^:]{1,24}):\s+(.+)$/.exec(head);
  let intent = classify(colon ? colon[2] : head);
  // "Bug: login page flickers": the prefix says what the words after it don't.
  if (colon && intent === 'other') intent = classify(colon[1]);
  if (intent !== 'mechanical' && intent !== 'light' && (title.match(HEAVY) ?? []).length) return 'heavy';
  return intent;
}

function classify(s: string): Intent {
  if (MECHANICAL_VERB.test(s) || BUMP_OBJECT.test(s) || MECHANICAL_OBJECT.test(s)) return 'mechanical';
  if (LIGHT_VERB.test(s) || LIGHT_OBJECT.test(s)) return 'light';
  if (FIX_VERB.test(s)) return 'fix';
  if (FEATURE_VERB.test(s)) return 'feature';
  return FIX_WORD.test(s) ? 'fix' : 'other';
}

/** Distinct file and folder names in the text, not counting links to notes or web addresses. */
function pathRefs(text: string): number {
  const plain = text.replace(/\[\[[^\]]*\]\]/g, ' ').replace(/https?:\/\/\S+/gi, ' ');
  const found = new Set<string>();
  for (const m of plain.matchAll(FILE_REF)) found.add(m[0].replace(/^\.?\.?\//, '').toLowerCase());
  for (const m of plain.matchAll(DIR_REF)) {
    const dir = m[0].replace(/^\.?\.?\//, '').toLowerCase().replace(/[./]+$/, '');
    // A folder holding a file already named counts once.
    if (![...found].some((f) => f.startsWith(`${dir}/`))) found.add(dir);
  }
  return found.size;
}

/**
 * `own` is the card's own text (its title, then its body without Clauto's "↳" notes and without the
 * linked notes, which only count as `notes`, how many there are).
 */
export function sizeCard(own: string, notes = 0): { cx: number; intent: Intent; why: string } {
  const text = (own ?? '')
    .split(/\r?\n/)
    .filter((l) => !/^\s*(?:%%\s*)?↳/.test(l))
    .join('\n')
    .trim();
  const title = text.split('\n')[0] ?? '';
  const intent = intentOf(title);
  const heavyWords = new Set((title.match(HEAVY) ?? []).map((w) => w.toLowerCase()));
  const base = BASE[intent] + (intent === 'heavy' ? Math.min(0.1, 0.05 * (heavyWords.size - 1)) : 0);

  const tokens = Math.max(1, text.length / 4);
  const len = 0.15 * clamp01((Math.log10(tokens) - 1.1) / 1.4);
  const lines = text.split('\n').slice(1);
  const steps = lines.filter((l) => /^\s*(?:[-*+]|\d+[.)])\s+/.test(l)).length;
  const modals = Math.min(3, text.match(MODAL)?.length ?? 0);
  const criteria = steps + modals;
  const crit = Math.min(0.15, 0.03 * criteria);
  const files = pathRefs(text);
  const paths = Math.min(0.12, 0.03 * files);
  const code = /```/.test(text) ? 0.05 : 0;
  const wide = GLOBAL.test(text) ? 0.1 : 0;
  const linked = Math.min(0.05, 0.03 * Math.max(0, notes));
  const detail = len + crit + paths + code + wide + linked;

  // A typo or a rename stays small however much is written about it.
  if (intent === 'mechanical') return { cx: round2(Math.min(0.2, base + 0.5 * detail)), intent, why: 'mechanical change' };
  const narrow = Math.min(0.12, 0.06 * (text.match(NARROW)?.length ?? 0));
  const why = [
    intent === 'other' ? 'task' : intent === 'heavy' ? `heavy (${[...heavyWords][0]})` : intent,
    criteria ? `${criteria} criteri${criteria === 1 ? 'on' : 'a'}` : '',
    files ? `${files} file${files === 1 ? '' : 's'}` : '',
    wide ? 'wide reach' : '',
    notes > 0 ? `${notes} linked note${notes === 1 ? '' : 's'}` : '',
    code ? 'code' : '',
    narrow ? 'kept small' : '',
  ].filter(Boolean).join(', ');
  return { cx: round2(clamp01(base + detail - narrow)), intent, why };
}
