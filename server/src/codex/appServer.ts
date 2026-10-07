import spawn from 'cross-spawn';
import { createInterface } from 'node:readline';
import { killTree } from '../platform.ts';
import { codexBin, codexEnv } from './codex.ts';
import { VERSION } from '../version.ts';

/** Why `codex app-server` gave no answer: no CLI, it exited first, it took too long, or it answered with an error. */
export type AppServerFailure = { kind: 'missing' } | { kind: 'closed' } | { kind: 'timeout' } | { kind: 'error'; message: string };

/**
 * One read-only request to `codex app-server` (JSON-RPC over stdio), after its handshake: no inference, nothing
 * billed. The server is started for the request and stopped once it answers.
 */
export function appServerCall(method: string, params: object = {}, timeoutMs = 15_000): Promise<{ result: any } | { failure: AppServerFailure }> {
  return new Promise((resolve) => {
    const child = spawn(codexBin(), ['app-server'], { env: codexEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let settled = false;
    const rl = createInterface({ input: child.stdout! });
    const done = (r: { result: any } | { failure: AppServerFailure }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      rl.close();
      child.stdin?.end();
      killTree(child);
      resolve(r);
    };
    const timer = setTimeout(() => done({ failure: { kind: 'timeout' } }), timeoutMs);
    const send = (v: object) => child.stdin?.write(JSON.stringify(v) + '\n');
    child.stdin?.on('error', () => {});
    child.stderr?.resume();
    child.on('error', () => done({ failure: { kind: 'missing' } }));
    child.on('close', () => done({ failure: { kind: 'closed' } }));
    rl.on('line', (line) => {
      let d;
      try { d = JSON.parse(line); } catch { return; }
      if (d.error) return done({ failure: { kind: 'error', message: String(d.error.message ?? '') } });
      if (d.id === 1) {
        send({ method: 'initialized', params: {} });
        send({ id: 2, method, params });
      }
      if (d.id === 2) done({ result: d.result });
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'clauto', title: 'Clauto', version: VERSION } } });
  });
}
