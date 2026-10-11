import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conflictCommands } from '../../shared/merge.ts';

test('conflict repair commands quote branch names and affected files as literal shell arguments', () => {
  const conflict = { branch: "clauto/it's-$feature", title: 'Feature', base: 'alice/work', reason: 'Conflict', files: ["it's a file.txt", '$(echo danger).txt', '-flag.txt'] };
  assert.deepEqual(conflictCommands(conflict, 'powershell'), {
    start: "git switch 'clauto/it''s-$feature'\ngit rebase 'alice/work'",
    continue: "git add -- 'it''s a file.txt' '$(echo danger).txt' '-flag.txt'\ngit rebase --continue",
    finish: "git switch 'alice/work'",
  });
  assert.deepEqual(conflictCommands(conflict, 'sh'), {
    start: "git switch 'clauto/it'\"'\"'s-$feature'\ngit rebase 'alice/work'",
    continue: "git add -- 'it'\"'\"'s a file.txt' '$(echo danger).txt' '-flag.txt'\ngit rebase --continue",
    finish: "git switch 'alice/work'",
  });
});
