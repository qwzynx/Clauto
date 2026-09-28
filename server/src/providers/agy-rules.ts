import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Db } from '../db.ts';
import type { Project } from '../../../shared/types.ts';

// agy has no per-run allowlist flag; headless runs only honour permissions.allow
// in its global settings. Clauto adds its rules there only when the user clicks
// "Sync", and remembers exactly which rules it added so it can take them back out.

export function agySettingsFile(): string {
  return process.env.CLAUTO_AGY_SETTINGS ?? join(homedir(), '.gemini/antigravity-cli/settings.json');
}

export function agyRulesFor(p: Project): string[] {
  const rules = ['command(git status)', 'command(git diff)', 'command(git log)', 'command(ls)'];
  if (p.testCommand.trim()) rules.push(`command(${p.testCommand.trim()})`);
  for (const t of p.allowedTools) {
    const m = /^Bash\((.+?)(:\*|\s\*)?\)$/.exec(t.trim());
    if (m) rules.push(`command(${m[1].trim()})`);
    else if (/^(command|read_file|write_file|mcp)\(/.test(t.trim())) rules.push(t.trim());
  }
  return [...new Set(rules)];
}

export function syncAgyRules(db: Db, projects: Project[]): { file: string; added: string[]; removed: string[]; rules: string[] } {
  const file = agySettingsFile();
  const settings = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  const managed = new Set(db.getMeta<string[]>('agyManagedRules', []));
  const desired = new Set(projects.filter((p) => p.provider === 'antigravity' && p.enabled).flatMap(agyRulesFor));

  settings.permissions ??= {};
  const allow: string[] = Array.isArray(settings.permissions.allow) ? settings.permissions.allow : [];
  const existing = new Set(allow);
  const removed = [...managed].filter((r) => !desired.has(r) && existing.has(r));
  // Rules the user had before Clauto are never touched or claimed.
  const added = [...desired].filter((r) => !existing.has(r));
  settings.permissions.allow = [...allow.filter((r) => !removed.includes(r)), ...added];

  const tmp = `${file}.clauto.tmp`;
  writeFileSync(tmp, JSON.stringify(settings, null, 2) + '\n');
  renameSync(tmp, file);
  const stillManaged = [...managed].filter((r) => !removed.includes(r) && desired.has(r));
  db.setMeta('agyManagedRules', [...new Set([...stillManaged, ...added])]);
  return { file, added, removed, rules: [...desired] };
}
