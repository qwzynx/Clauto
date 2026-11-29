import { serve } from '@hono/node-server';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { resolve } from 'node:path';
import { Db } from './db.ts';
import { Auth } from './auth.ts';
import { installService, uninstallService, clearPidFile, pidFile } from './service.ts';
import * as launcher from './launcher.ts';
import { inShell, onShell } from './shell.ts';
import type { AppState } from '../../shared/types.ts';

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

function addresses(port: number): string[] {
  const out = [`http://localhost:${port}`];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    for (const a of list ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const tag = name.startsWith('tailscale') || a.address.startsWith('100.') ? 'tailnet, no PIN' : 'LAN, PIN';
      out.push(`http://${a.address}:${port}  (${tag})`);
    }
  }
  return out;
}

const HELP = `usage: clauto <command>

Everyday
  open                  start Clauto if needed and open it as an app window
  start | stop | restart
  status                what autopilot is doing and current usage
  logs [-f]             recent server logs (-f to follow)

Setup
  install [--boot] [--no-boot] [--no-service] [--no-open] [--port 4711]
                        link the \`clauto\` command, add it to your app launcher,
                        install the background service and set a PIN
                        (--boot: start before login; Linux only)
  set-pin [pin]         set the PIN for LAN devices
  phone                 serve Clauto over HTTPS in your tailnet and show a QR code
                        to open it on your phone and install it as an app
  update                git pull, reinstall dependencies, rebuild and restart
  uninstall [--purge]   remove the service, command and launcher entry (--purge: also your data)

Advanced
  serve [--port 4711] [--host ::] [--data-dir <folder>] [--restart-on-change]
                                    run the server in the foreground
                                    (--data-dir: keep the database and logs in another folder, e.g. for development;
                                     --restart-on-change: exit when server code changes, for a supervisor to restart)
  install-service [--boot] | uninstall-service
  supervise [--port 4711]           keep the server running, restarting it if it exits (the Windows service)`;

async function main() {
  const [cmd = 'help', ...args] = process.argv.slice(2);
  // Before anything opens the data folder, so it works the same on every OS (no `VAR=x node …` needed).
  const dataFolder = flag(args, 'data-dir');
  if (dataFolder) process.env.CLAUTO_DATA_DIR = resolve(dataFolder);
  const port = launcher.resolvePort(flag(args, 'port'));

  switch (cmd) {
    case 'serve': {
      // Loaded only here: `clauto open`, `stop` and the like start without the whole server.
      const [{ createApp }, { installed }, { exitOnCodeChange }] = await Promise.all([import('./app.ts'), import('./providers.ts'), import('./reload.ts')]);
      // A stray rejection (a failed notification, a dropped connection) shouldn't take a running autopilot down.
      process.on('unhandledRejection', (reason) => console.error('[unhandled rejection]', reason));
      // Anything else leaves the process in an unknown state: log it and let the service supervisor restart us.
      process.on('uncaughtException', (err) => {
        console.error('[uncaught exception]', err);
        process.exit(1);
      });
      const host = flag(args, 'host') ?? process.env.CLAUTO_HOST ?? '::';
      const supervised = args.includes('--restart-on-change');
      const server = createApp({ installed, port, restart: async () => {
        server.close();
        httpServer.close();
        // Service managers and the desktop app relaunch a supervised server. A standalone server replaces itself
        // with the same arguments and environment, including its port, host and data folder.
        if (!supervised && !inShell) {
          const child = spawn(process.execPath, process.argv.slice(1), {
            cwd: process.cwd(), env: process.env, detached: true, stdio: 'inherit', windowsHide: true,
          });
          await new Promise<void>((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
          // The replacement is a background process, even when the original was foreground.
          // Record it so `clauto stop` can still stop the app after an update.
          writeFileSync(pidFile(), String(child.pid));
          child.unref();
        }
        process.exit(0);
      } });
      const httpServer = serve({ fetch: server.app.fetch, port, hostname: host }, () => {
        console.log(`Clauto listening on:\n  ${addresses(port).join('\n  ')}`);
        server.boot();
        void server.updates.check();
        // After an update, the launcher entry written at install time may be out of date.
        if (!inShell && launcher.refreshLauncherEntry()) console.log('Updated the app launcher entry.');
      });
      if (supervised) exitOnCodeChange(server);
      // Exit straight away: state is already in SQLite, and an interrupted task
      // resumes from its saved session on the next start. Phones showing the live status are told first, for up
      // to 2 seconds, so they don't keep showing it as current.
      const exit = () => void Promise.race([Promise.all([server.live.goodbye(), server.ntfyLive.goodbye()]), new Promise((r) => setTimeout(r, 2000))]).finally(() => process.exit(0));
      process.on('SIGTERM', exit);
      process.on('SIGINT', exit);
      // The desktop app quitting: a utility process gets no signal it could catch on Windows.
      onShell('quit', exit);
      process.on('exit', () => clearPidFile());
      break;
    }
    case 'open':
      await launcher.open(port);
      break;
    case 'start':
      await launcher.start(port);
      break;
    case 'stop':
      await launcher.stop();
      break;
    case 'restart':
      await launcher.restart(port);
      break;
    case 'logs':
      launcher.logs(args.includes('-f') || args.includes('--follow'));
      break;
    case 'install':
      await launcher.install({
        port: Number(flag(args, 'port') ?? launcher.DEFAULT_PORT),
        boot: args.includes('--boot') ? true : args.includes('--no-boot') ? false : null,
        service: !args.includes('--no-service'),
        openAfter: !args.includes('--no-open'),
      });
      break;
    case 'uninstall':
      await launcher.uninstall(args.includes('--purge'));
      break;
    case 'update':
      await launcher.update(port);
      break;
    case 'set-pin': {
      let pin = args[0]?.startsWith('--') ? undefined : args[0];
      if (pin) {
        console.log('Note: a PIN typed on the command line stays in your shell history. Run `clauto set-pin` with no argument to be asked for it privately.');
      } else {
        const [first, again] = await launcher.askHidden(['New PIN (6–12 digits): ', 'Repeat the PIN: ']);
        if (first !== again) throw new Error('The PINs did not match; nothing was changed.');
        pin = first;
      }
      new Auth(new Db()).setPin(pin);
      console.log('PIN set. Devices that used the old PIN will need the new one.');
      break;
    }
    case 'phone': {
      const [{ Tailscale }, { renderUnicodeCompact }] = await Promise.all([import('./tailscale.ts'), import('uqr')]);
      const s = await new Tailscale(port).enable();
      process.exitCode = s.state === 'ready' && !s.funnel ? 0 : 1;
      if (s.state === 'ready') {
        console.log(`Clauto on your phone: ${s.url}\n`);
        // White on black whatever the terminal's colors, so the code isn't inverted on a light theme.
        const qr = renderUnicodeCompact(s.url, { border: 2 }).split('\n');
        console.log((process.stdout.isTTY ? qr.map((l) => `\x1b[97;40m${l}\x1b[0m`) : qr).join('\n'));
        console.log("\nScan it with the phone's camera (Tailscale on, signed in to the same account), then tap Install.");
        if (s.funnel) console.log('\nWarning: Tailscale Funnel also publishes this address on the internet. Turn it off; see `tailscale funnel status`.');
      } else if (s.state === 'no-https') {
        console.log(`Tailscale needs HTTPS turned on for your tailnet, once. Open this page and turn it on:\n  ${s.enableUrl}\nThen run \`clauto phone\` again.`);
      } else if (s.state === 'missing') {
        console.log('Install Tailscale on this computer and on your phone, and sign in to both with the same account: https://tailscale.com/download\nThen run `clauto phone` again.');
      } else if (s.state === 'stopped') {
        console.log(`${s.detail} Open Tailscale and sign in, then run \`clauto phone\` again.`);
      } else if (s.state === 'busy') {
        console.log('Tailscale already serves something else on ports 443 and 8443 of this computer. Free one (see `tailscale serve status`), then run `clauto phone` again.');
      } else {
        console.log(`Could not set up phone access: ${s.state === 'error' ? s.detail : s.state}`);
      }
      break;
    }
    case 'supervise':
      await launcher.supervise(port);
      break;
    case 'install-service':
      for (const line of installService(port, args.includes('--boot'))) console.log(line);
      console.log(`\nOpen ${addresses(port)[0]}`);
      break;
    case 'uninstall-service':
      for (const line of uninstallService()) console.log(line);
      break;
    case 'status': {
      if (!(await launcher.isRunning(port))) {
        console.log('Clauto is not running. Start it with `clauto open` or `clauto start`.');
        process.exitCode = 1;
        break;
      }
      const s = (await (await fetch(`http://127.0.0.1:${port}/api/state`)).json()) as AppState;
      console.log(`Clauto on http://localhost:${port}`);
      if (s.settings?.simpleMode) {
        const cur = s.autopilot.current;
        console.log(`mode: simple (no autopilot)${cur?.taskId && s.autopilot.mode === 'working' ? ` · running "${cur.title}": ${cur.step}` : ''}`);
      } else console.log(`autopilot: ${s.autopilot.mode} (${s.autopilot.reason})`);
      for (const provider of s.settings?.providers ?? ['claude']) {
        const u = s.providerUsage?.[provider] ?? (provider === 'claude' ? s.usage : null);
        if (u) console.log(`${provider}: window ${u.window.usedPct ?? '?'}%  week ${u.week.usedPct ?? '?'}%  (${u.source})`);
      }
      break;
    }
    case 'help':
    case '--help':
    case '-h':
      console.log(HELP);
      break;
    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().then(
  () => {
    // In the desktop app's utility process the message port keeps the process alive: a one-off command ends here,
    // once what it printed has reached the app.
    if (inShell && process.argv[2] !== 'serve') process.stdout.write('', () => process.exit());
  },
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
