#!/usr/bin/env node
import { readFileSync, writeFileSync, appendFileSync, existsSync, unlinkSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';
const args = process.argv.slice(2);
const out = (d) => process.stdout.write(JSON.stringify(d) + '\n');
if (args[0] === 'app-server') {
  createInterface({ input: process.stdin }).on('line', (line) => {
    const d = JSON.parse(line);
    if (d.method === 'initialize') out({ id: d.id, result: {} });
    if (d.method === 'account/rateLimits/read') out({ id: d.id, result: { rateLimits: { primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 7200 }, secondary: { usedPercent: 8, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 86400 } } } });
  });
} else {
  const prompt = readFileSync(0, 'utf8');
  const resume = args[1] === 'resume' ? args.at(-2) : null;
  const session = resume ?? randomUUID();
  if (process.env.FAKE_CODEX_LOG) appendFileSync(process.env.FAKE_CODEX_LOG, JSON.stringify({ args, prompt, resume, session, hasApiKey: !!(process.env.OPENAI_API_KEY || process.env.CODEX_API_KEY || process.env.CODEX_ACCESS_TOKEN) }) + '\n');
  out({ type: 'thread.started', thread_id: session });
  if (prompt.includes('[slow-codex]')) await new Promise((r) => setTimeout(r, 5000));
  if (prompt.includes('[rate-codex]') && !resume) {
    out({ type: 'turn.failed', error: { message: 'Usage limit reached' } });
    process.exit(1);
  }
  if (prompt.includes('[error-codex]')) {
    out({ type: 'turn.failed', error: { message: 'Task failed' } });
    process.exit(1);
  }
  const schemaPath = args[args.indexOf('--output-schema') + 1];
  const schema = args.includes('--output-schema') ? JSON.parse(readFileSync(schemaPath, 'utf8')) : null;
  const review = prompt.includes('Review the implementation');
  let result;
  if (schema?.properties.ideas) result = { ideas: Array.from({ length: schema.properties.ideas.minItems }, (_, i) => ({ title: `Codex idea ${i}`, details: 'Improve a concrete feature.' })) };
  else if (schema) {
    writeFileSync(review ? 'review.txt' : 'codex-work.txt', review ? 'Reviewed and fixed\n' : 'Codex implementation\n');
    if (prompt.includes('Fix the problem') && existsSync('FAIL')) unlinkSync('FAIL');
    result = { status: 'done', summary: review ? 'Reviewed the implementation' : 'Implemented the card', question: null, commits: [] };
  }
  out({ type: 'item.started', item: { type: 'command_execution', command: 'git diff' } });
  out({ type: 'item.completed', item: { type: 'agent_message', text: result ? JSON.stringify(result) : 'Codex says hello' } });
  out({ type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 25, output_tokens: 50 } });
}
