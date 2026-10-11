import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EFFORTS, CODEX_EFFORTS } from '../../shared/types.ts';
import { DEFAULT_SETTINGS } from '../src/db.ts';
import { codexLadderOf } from '../src/providers.ts';
import { baseOnly, conflictRung, countHunks, filesWithMarkers, strongerRung } from '../src/autopilot/resolve.ts';

test('conflicts resolve on a mid-ladder rung: cheap, but never the cheapest', () => {
  const ladder = DEFAULT_SETTINGS.ladder;
  assert.deepEqual(conflictRung(ladder, null, EFFORTS, 1, 2), { model: 'sonnet', effort: 'medium' });
  assert.deepEqual(conflictRung(ladder, null, EFFORTS, 4, 9), { model: 'sonnet', effort: 'high' });
  assert.deepEqual(strongerRung(ladder, null, EFFORTS, { model: 'sonnet', effort: 'medium' }), { model: 'sonnet', effort: 'high' });
  assert.deepEqual(strongerRung(ladder, null, EFFORTS, { model: 'opus', effort: 'max' }), { model: 'opus', effort: 'max' });
  // Autopilot's range in Settings bounds it.
  assert.deepEqual(conflictRung(ladder, { min: { model: 'opus', effort: 'medium' }, max: null }, EFFORTS, 1, 1).model, 'opus');
  assert.deepEqual(conflictRung(codexLadderOf(), null, CODEX_EFFORTS, 1, 1), { model: 'default', effort: 'medium' });
});

test('conflict markers are found and counted; README files keep the base side', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clauto-resolve-'));
  writeFileSync(join(dir, 'a.txt'), 'x\n<<<<<<< HEAD\nbase\n=======\ncard\n>>>>>>> abc (card)\n<<<<<<< HEAD\n1\n=======\n2\n>>>>>>> abc\n');
  writeFileSync(join(dir, 'b.md'), 'Title\n=======\nresolved\n');
  assert.deepEqual(filesWithMarkers(dir, ['a.txt', 'b.md', 'gone.txt']), ['a.txt']);
  assert.equal(countHunks(dir, ['a.txt', 'b.md']), 2);
  assert.deepEqual(baseOnly(['README.md', 'src/x.ts', 'docs/readme']), { keepBase: ['README.md', 'docs/readme'], forAi: ['src/x.ts'] });
});
