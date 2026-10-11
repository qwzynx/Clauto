import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { UpdateStatus } from '../../shared/types.ts';
import { UpdateReload } from '../../web/src/lib/update-reload.ts';

function fixture() {
  let reloads = 0;
  const reload = new UpdateReload(() => { reloads++; });
  const observe = (state: UpdateStatus['state'], instanceId = 'old') => reload.observe({
    instanceId, state, checkedAt: null, currentCommit: null, latestCommit: null,
    commitsBehind: 0, canUpdate: false, message: '', error: null,
  });
  return { observe, get reloads() { return reloads; } };
}

test('a completed update reloads once when the new server reconnects', () => {
  const f = fixture();
  f.observe('updating');
  f.observe('restarting');
  assert.equal(f.reloads, 0, 'wait for the new server to be ready');
  f.observe('checking', 'new');
  f.observe('current', 'new');
  assert.equal(f.reloads, 1);
});

test('a current build or failed install does not reload the page', () => {
  for (const result of ['current', 'error'] as const) {
    const f = fixture();
    f.observe('updating');
    f.observe(result);
    f.observe('checking');
    f.observe('current');
    assert.equal(f.reloads, 0);
  }
});

test('the new UI reloads even if its startup update check fails or the restarting event was missed', () => {
  const f = fixture();
  f.observe('updating');
  f.observe('error', 'new');
  assert.equal(f.reloads, 1);
});

test('a background check and an unrelated server restart do not trigger an update reload', () => {
  const f = fixture();
  f.observe('checking');
  f.observe('available');
  f.observe('current', 'new');
  assert.equal(f.reloads, 0);
});
