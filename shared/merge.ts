import type { MergeConflict } from './types.ts';

/** Commands are displayed/copied, never executed by the app. Quote repo data as literal shell arguments. */
export function conflictCommands(conflict: MergeConflict, shell: 'powershell' | 'sh') {
  const quote = (value: string) => shell === 'powershell'
    ? `'${value.replaceAll("'", "''")}'`
    : `'${value.replaceAll("'", "'\"'\"'")}'`;
  return {
    start: `git switch ${quote(conflict.branch)}\ngit rebase ${quote(conflict.base)}`,
    continue: `git add -- ${conflict.files.map(quote).join(' ')}\ngit rebase --continue`,
    finish: `git switch ${quote(conflict.base)}`,
  };
}
