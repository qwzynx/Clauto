#!/usr/bin/env node
// Stand-in for `claude -p --output-format stream-json`, shaped like the real
// output captured in test/fixtures/claude-stream.jsonl.
//
// Behaviour is picked by markers in the prompt:
//   [edit-first]   -> writes early.txt (first run only) before anything else, so a pause leaves uncommitted work behind
//   [no-change]    -> finishes without touching a file
//   [ai-commit]    -> commits its own work on the current branch (tools forbid it, but it must be handled)
//   [switch-branch] -> checks out a new branch 'rogue' after writing its work
//   [lose-session] -> a resumed run fails with 'No conversation found'
//   [needs-input]  -> structured status needs_input
//   [fail-tests]   -> creates FAIL (the tests fail while it exists); a resumed fix run removes it
//   [fail-twice]   -> creates FAIL and never fixes it
//   [hang]         -> prints nothing after its first line (for the watchdog)
//   $PROJ_VAR      -> its value is recorded in $FAKE_LOG as env.PROJ_VAR
//   [slow]         -> sleeps FAKE_SLOW_MS (default 4000) before finishing
//   [error]        -> exits with an error result
//   [error-once]   -> errors on the first call only; a resumed call (the retry) goes through
//   [ratelimit]    -> rejected rate limit event
//   $FAKE_DOWN     -> while that file exists, every run (probes too) fails with a 529 overloaded error
//   [split]        -> writes a.txt and b.txt and proposes two commits (one with a co-author line to strip)
//   [own-file]     -> writes its work to <session>.txt instead of work.txt, so branches don't conflict
//   [needs-input] also leaves partial work in partial.txt
//   --json-schema asking for "ideas" -> that many Icebox ideas; none when a card on the board has [bad-ideas],
//     and only after FAKE_SLOW_MS when one has [slow-ideas]
//   --json-schema asking for "related" -> whether the new card continues the earlier one: yes when the new card has [related]
//     (the earlier card's text is not looked at); [chain-error] in the new card makes that run fail
//   [big-chat]     -> reports a chat of 90000 tokens (else 1150) on its assistant messages
//   [new-session]  -> a resumed run reports a new session id
// Every invocation is appended to $FAKE_LOG as JSON (argv + prompt).
import { appendFileSync, writeFileSync, existsSync, unlinkSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const args = process.argv.slice(2);
const val = (f) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};
const prompt = readFileSync(0, 'utf8');
const resume = val('--resume');
const session = resume ?? randomUUID();
const log = process.env.FAKE_LOG;
// For a resumed session, the task markers live in the session's first prompt.
const earlier = log && existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
const original = earlier.find((e) => e.session === session && !e.resume)?.prompt ?? prompt;
// The id a run reports: a resumed run with [new-session] in its prompt or its session's first prompt reports a new one.
const sid = resume && (prompt.includes('[new-session]') || original.includes('[new-session]')) ? randomUUID() : session;
if (log) appendFileSync(log, JSON.stringify({ args, prompt, resume: resume ?? null, session, cwd: process.cwd(), env: { PROJ_VAR: process.env.PROJ_VAR ?? null } }) + '\n');

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const counterFile = process.env.FAKE_COUNTER;
let util = 0.1;
if (counterFile) {
  util = existsSync(counterFile) ? Number(readFileSync(counterFile, 'utf8')) : 0.1;
  writeFileSync(counterFile, String(Math.round((util + 0.03) * 100) / 100));
}

out({ type: 'system', subtype: 'init', cwd: process.cwd(), session_id: sid, model: val('--model'), permissionMode: val('--permission-mode') });

const has = (m) => prompt.includes(m) || original.includes(m);

if (process.env.FAKE_DOWN && existsSync(process.env.FAKE_DOWN)) {
  out({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', session_id: sid, total_cost_usd: 0, usage: {}, permission_denials: [], api_error_status: 529 });
  process.exit(1);
}

// Whether a card continues the earlier card's chat: the text before the earlier card's description is the new card's.
if (val('--json-schema')?.includes('"related"')) {
  const card = prompt.split('This is what is already on the earlier branch:')[0];
  if (card.includes('[chain-error]')) {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'simulated classifier failure', session_id: sid, total_cost_usd: 0, usage: {}, permission_denials: [] });
    process.exit(1);
  }
  const answer = { related: card.includes('[related]'), reason: 'same area' };
  out({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(answer), structured_output: answer, session_id: sid, total_cost_usd: 0.01, modelUsage: { 'claude-haiku-4-5': { costUSD: 0.01 } }, usage: { input_tokens: 40, output_tokens: 10 }, permission_denials: [], num_turns: 1 });
  process.exit(0);
}

// Merge conflicts: keep both sides of every conflicted file listed, base first. A file whose conflict
// mentions [unresolvable], or any while $FAKE_NO_RESOLVE is set, is left as it is and reported unresolved.
if (val('--json-schema')?.includes('"resolved"')) {
  const root = execFileSync('git', ['rev-parse', '--show-toplevel']).toString().trim();
  const files = (prompt.split('Files with conflicts')[1] ?? '').split('\n\n')[0].split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2));
  let resolved = !process.env.FAKE_NO_RESOLVE;
  for (const f of files) {
    const file = `${root}/${f}`;
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    if (!resolved || text.includes('[unresolvable]')) {
      resolved = false;
      continue;
    }
    if (prompt.includes('[touch-readme]')) writeFileSync(`${root}/README.md`, 'changed by the resolver\n');
    writeFileSync(file, text.split('\n').filter((l) => !/^(<{7}|={7}|>{7}|\|{7})/.test(l)).join('\n'));
  }
  const answer = resolved ? { status: 'resolved', summary: 'kept both sides', verification: 'Simulated.' } : { status: 'unresolved', summary: 'the two changes contradict each other', verification: 'Simulated.' };
  out({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(answer), structured_output: answer, session_id: sid, total_cost_usd: 0.05, usage: { input_tokens: 60, output_tokens: 20 }, permission_denials: [], num_turns: 1 });
  process.exit(0);
}

// Icebox ideas: as many as the schema asks for. The prompt lists the board's cards, so task markers don't apply.
const schema = val('--json-schema') ? JSON.parse(val('--json-schema')) : null;
if (schema?.properties?.ideas) {
  // A card on the board with [slow-ideas] makes this run take a while, so it can be skipped.
  if (prompt.includes('[slow-ideas]')) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_SLOW_MS ?? 4000)));
  const n = schema.properties.ideas.minItems;
  const ideas = prompt.includes('[bad-ideas]') ? [] : Array.from({ length: n }, (_, i) => ({ title: `Idea ${session.slice(0, 4)}-${i + 1}`, details: `Why idea ${i + 1} helps.` }));
  const reset = Math.floor(Date.now() / 1000) + 3 * 3600;
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: reset, rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: util, resetsAt: reset }, seven_day: { utilization: util / 4, resetsAt: reset + 86400 * 3 } } }, session_id: sid });
  out({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify({ ideas }), structured_output: { ideas }, session_id: sid, total_cost_usd: 0.05, usage: { input_tokens: 50, output_tokens: 20 }, permission_denials: [], num_turns: 1 });
  process.exit(0);
}

// A saved session the CLI no longer has: the real one prints this to stderr and exits without a result.
if (has('[lose-session]') && resume) {
  process.stderr.write(`No conversation found with session ID: ${resume}\n`);
  process.exit(1);
}

// Only the first run: after a pause the file has to come back from what Clauto kept, not from a second run.
if (has('[edit-first]') && !resume) writeFileSync('early.txt', 'edited before the pause\n');

// Goes quiet after its first line, as a hung CLI does.
if (has('[hang]')) await new Promise((r) => setTimeout(r, 600_000));

if (has('[slow]')) await new Promise((r) => setTimeout(r, Number(process.env.FAKE_SLOW_MS ?? 4000)));

if (has('[ratelimit]') && !resume) {
  out({ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: Math.floor(Date.now() / 1000) + 3600, unifiedWindows: { five_hour: { utilization: 1, resetsAt: Math.floor(Date.now() / 1000) + 3600 }, seven_day: { utilization: 0.5, resetsAt: Math.floor(Date.now() / 1000) + 86400 } } }, session_id: sid });
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: "You've hit your usage limit", session_id: sid, total_cost_usd: 0, usage: {}, permission_denials: [], api_error_status: 429 });
  process.exit(1);
}

// Fails once, on the first call (not a resumed one), then behaves: a flaky run, which a retry in the same session gets past.
if (has('[error-once]') && !resume) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'simulated flaky failure', session_id: sid, total_cost_usd: 0.01, usage: {}, permission_denials: [] });
  process.exit(1);
}

if (has('[error]')) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'simulated failure', session_id: sid, total_cost_usd: 0.01, usage: {}, permission_denials: [] });
  process.exit(1);
}

const checking = prompt.startsWith('Before Clauto takes your work');
if (checking && (has('[check-error]') || (has('[check-error-once]') && !earlier.some((e) => e.session === session && e.prompt.startsWith('Before Clauto takes your work'))))) {
  out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'simulated check failure', session_id: sid, total_cost_usd: 0.01, usage: {}, permission_denials: [] });
  process.exit(1);
}

const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: has('[big-chat]') ? 90000 : 1000, cache_creation_input_tokens: 50 };
out({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Write', input: { file_path: 'work.txt' } }], usage }, session_id: sid });

let structured = { status: 'done', summary: 'made the change' };
if (has('[needs-input]') || (has('[needs-once]') && !resume)) {
  structured = { status: 'needs_input', summary: 'unclear', question: 'Which database should I use?' };
  appendFileSync('partial.txt', 'started\n');
}
else if (has('[fail-twice]')) writeFileSync('FAIL', 'x');
else if (has('[fail-tests]')) {
  if (prompt.includes('Fix the problem') || earlier.some((e) => e.session === session && e.prompt.includes('Fix the problem'))) {
    if (existsSync('FAIL')) unlinkSync('FAIL');
  } else writeFileSync('FAIL', 'x');
}
else if (has('[second-fix]')) {
  const repairs = earlier.filter((e) => e.session === session && e.prompt.includes('Fix the problem')).length + Number(prompt.includes('Fix the problem'));
  if (repairs < 2) writeFileSync('FAIL', 'x');
  else if (existsSync('FAIL')) unlinkSync('FAIL');
}
if (has('[incomplete-once]') && !resume) structured = { status: 'in_progress', summary: 'built the scaffold', remaining: ['Wire the feature into the app'] };
if (has('[remaining-once]') && !resume) structured = { status: 'done', summary: 'built the scaffold', remaining: ['Wire the feature into the app'] };
if (has('[malformed]') || (has('[malformed-once]') && !resume)) structured = { summary: 'I will implement this next.' };
if (structured.status === 'done' && !has('[no-change]')) appendFileSync(has('[own-file]') ? `${session.slice(0, 8)}.txt` : 'work.txt', `${original.split('\n')[0]}\n`);
if (has('[ai-commit]')) {
  execFileSync('git', ['add', '-A']);
  execFileSync('git', ['commit', '-qm', 'AI committed this itself']);
}
if (has('[switch-branch]')) execFileSync('git', ['checkout', '-qb', 'rogue']);
if (has('[split]')) {
  writeFileSync('a.txt', 'a\n');
  writeFileSync('b.txt', 'b\n');
  structured.commits = [
    { message: 'Add a', files: ['./a.txt'] },
    { message: 'Add b and the work log\n\nCo-Authored-By: Claude <noreply@anthropic.com>\n🤖 Generated with [Claude Code](https://claude.com/claude-code)', files: ['b.txt'] },
  ];
}

structured.verification = 'Simulated fixture verification.';
if (has('[unverified-once]') && !resume) delete structured.verification;

out({ type: 'assistant', message: { content: [{ type: 'text', text: structured.summary }], usage }, session_id: sid });
const reset = Math.floor(Date.now() / 1000) + 3 * 3600;
out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: reset, rateLimitType: 'five_hour', unifiedWindows: { five_hour: { utilization: util, resetsAt: reset }, seven_day: { utilization: util / 4, resetsAt: reset + 86400 * 3 } } }, session_id: sid });
out({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(structured), structured_output: structured, session_id: sid, total_cost_usd: 0.25, modelUsage: { [`claude-${val('--model') ?? 'sonnet'}-5`]: { costUSD: 0.2 }, 'claude-haiku-4-5': { costUSD: 0.05 } }, usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 1000, cache_creation_input_tokens: 0, output_tokens_details: { thinking_tokens: 10 } }, permission_denials: [], num_turns: 2 });
