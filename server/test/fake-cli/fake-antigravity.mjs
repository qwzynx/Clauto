#!/usr/bin/env node
// Stand-in for `agy` (Antigravity CLI):
//   - `agy --version`
//   - `agy models`
//   - `agy --output-format json --disable-slash-commands -p /usage`
//   - `agy --input-format stream-json --output-format stream-json ... -p ""`
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const args = process.argv.slice(2);
// FAKE_AGY_WRAPPED: write events the way agy 1.5 does, `{"event":"result","result":{…}}`, with `state` for a step's
// status, its text delta on the step itself and statuses in capitals.
const wrap = ({ type, ...o }) => {
  if (!type || o.command) return { type, ...o };
  const { conversation_id, delta, status, step, ...rest } = o;
  const inner = { ...rest, ...(conversation_id ? { conversation_id } : {}) };
  if (type === 'step_update') Object.assign(inner, { state: status, ...(delta ? { text_delta: delta.text_delta } : {}), ...(step?.tool_call ? { tool_call: step.tool_call } : {}) });
  else if (status) inner.status = String(status).toUpperCase();
  return type === 'init' ? { event: type, conversation_id, init: rest } : { event: type, [type]: inner };
};
const out = (o) => process.stdout.write(JSON.stringify(process.env.FAKE_AGY_WRAPPED ? wrap(o) : o) + '\n');
const val = (f) => {
  const i = args.indexOf(f);
  return i >= 0 ? args[i + 1] : undefined;
};

if (args.includes('--version')) {
  if (process.env.FAKE_AGY_VERSION_FAIL) process.exit(1);
  process.stdout.write('agy 1.4.5\n');
  process.exit(0);
}

if (args[0] === 'models') {
  const mode = process.env.FAKE_AGY_MODELS;
  if (mode === 'closed') {
    process.stderr.write('Not signed in. Run agy login.\n');
    process.exit(1);
  }
  if (mode === 'empty') {
    process.stdout.write('Available models:\n');
    process.exit(0);
  }
  process.stdout.write(
    [
      'Available models:',
      '  claude-opus-5-5-high',
      '  claude-sonnet-5-5',
      '  gemini-3.8-flash',
      '  gemini-4-argon-high',
      '  gemini-4-argon-low',
      '  gemini-4-argon-medium (default)',
      '  gpt-oss-120b-medium',
      '',
    ].join('\n'),
  );
  process.exit(0);
}

if (val('-p') === '/usage') {
  const mode = process.env.FAKE_AGY_USAGE;
  if (mode === 'closed') {
    process.stderr.write('Not logged in to Google account.\n');
    process.exit(1);
  }
  if (mode === 'error') {
    out({ type: 'result', status: 'error', error: { message: 'Quota service unavailable' } });
    process.exit(1);
  }
  if (mode === 'empty') {
    out({ type: 'result', status: 'success', command: { name: 'usage', data: { groups: [] } } });
    process.exit(0);
  }
  let usedPct = 25;
  const counterFile = process.env.FAKE_AGY_COUNTER;
  if (counterFile) {
    usedPct = existsSync(counterFile) ? Number(readFileSync(counterFile, 'utf8')) : 12;
    writeFileSync(counterFile, String(Math.min(100, usedPct + 4)));
  }
  const rem = Math.max(0, Math.min(100, 100 - usedPct));
  const weekRem = Math.max(0, Math.min(100, 100 - Math.round(usedPct / 2)));
  const reset5h = new Date(Date.now() + 3 * 3600 * 1000).toISOString();
  const resetWeek = new Date(Date.now() + 3 * 86400 * 1000).toISOString();
  out({
    type: 'result',
    status: 'success',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            id: 'gemini',
            name: 'Gemini',
            buckets: [
              { window: '5h', remaining_fraction: rem / 100, remaining_percent: `${rem}%`, reset_time: reset5h },
              { window: 'weekly', remaining_fraction: weekRem / 100, remaining_percent: `${weekRem}%`, reset_time: resetWeek },
            ],
          },
        ],
      },
    },
  });
  process.exit(0);
}

const rawStdin = readFileSync(0, 'utf8').trim();
let prompt = rawStdin;
if (rawStdin.startsWith('{')) {
  try {
    const parsed = JSON.parse(rawStdin);
    prompt = parsed.message?.text ?? parsed.message?.content ?? rawStdin;
  } catch {
    /* keep raw */
  }
}

const resume = val('--conversation') ?? null;
const session = resume ?? randomUUID();
const log = process.env.FAKE_AGY_LOG;
const earlier =
  log && existsSync(log)
    ? readFileSync(log, 'utf8')
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];
const original = earlier.find((e) => e.session === session && !e.resume)?.prompt ?? prompt;
if (log) {
  appendFileSync(
    log,
    JSON.stringify({
      args,
      prompt,
      resume,
      session,
      cwd: process.cwd(),
      hasApiKey: Boolean(process.env.GEMINI_API_KEY),
      apiKey: process.env.GEMINI_API_KEY ?? null,
      hasGoogleKey: Boolean(process.env.GOOGLE_API_KEY),
    }) + '\n',
  );
}

const has = (m) => prompt.includes(m) || original.includes(m);
const schemaRaw = val('--json-schema');
const schema = schemaRaw ? JSON.parse(schemaRaw) : null;

out({
  type: 'init',
  timestamp: new Date().toISOString(),
  session_id: session,
  conversation_id: session,
  model: val('--model') ?? 'gemini-4-argon-medium',
});

if (has('[ratelimit]')) {
  out({
    type: 'result',
    status: 'error',
    conversation_id: session,
    error: { message: 'RESOURCE_EXHAUSTED: You have exceeded your 5h usage quota' },
    usage: { input_tokens: 0, output_tokens: 0 },
  });
  process.exit(1);
}

if (has('[error]')) {
  out({
    type: 'result',
    status: 'error',
    conversation_id: session,
    error: { message: 'simulated antigravity failure' },
    usage: { input_tokens: 10, output_tokens: 0 },
  });
  process.exit(1);
}

const finish = (structured) => {
  const text = typeof structured === 'string' ? structured : JSON.stringify(structured);
  out({
    type: 'step_update',
    step_index: 1,
    step_type: 'tool',
    status: 'ACTIVE',
    step: { tool_call: { name: 'edit_file', args: { Path: 'work.txt' } } },
  });
  out({
    type: 'step_update',
    step_index: 2,
    step_type: 'agent_response',
    status: 'ACTIVE',
    delta: { text_delta: text },
  });
  out({
    type: 'result',
    timestamp: new Date().toISOString(),
    conversation_id: session,
    status: 'success',
    response: text,
    ...(typeof structured === 'object' && structured !== null ? { structured_output: structured } : {}),
    usage: {
      input_tokens: 80,
      output_tokens: 40,
      cache_read_tokens: 20,
      cache_write_tokens: 0,
      thinking_tokens: 10,
    },
  });
  process.exit(0);
};

if (schema?.properties?.sameBranchAs) {
  const first = /^clauto\/\S+$/m.exec(prompt)?.[0] ?? '';
  finish({ sameBranchAs: prompt.split('These finished cards')[0].includes('[related]') ? first : '' });
}

if (schema?.properties?.ideas) {
  const n = schema.properties.ideas.minItems ?? 2;
  finish({
    ideas: Array.from({ length: n }, (_, i) => ({
      title: `Agy idea ${i + 1}`,
      details: `Why agy idea ${i + 1} helps.`,
    })),
  });
}

if (prompt.startsWith('Review the implementation')) {
  if (!has('[no-review-write]')) appendFileSync('review.txt', 'reviewed by antigravity\n');
  finish({
    status: has('[review-fail]') ? 'needs_input' : 'done',
    summary: 'reviewed by antigravity',
    verification: 'Simulated Antigravity review.',
    question: has('[review-fail]') ? 'Review blocked this change.' : null,
    remaining: [],
    commits: [],
  });
}

if (!has('[no-change]') && !prompt.startsWith('Before Clauto takes your work')) {
  appendFileSync('work.txt', `${original.split('\n')[0]}\n`);
}
finish({
  status: 'done',
  summary: 'antigravity made the change',
  verification: 'Simulated Antigravity verification.',
  question: null,
  remaining: [],
  commits: [],
});
