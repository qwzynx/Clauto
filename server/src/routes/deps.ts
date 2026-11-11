// What the route files in this folder get from createApp (server/src/app.ts), which builds everything once.
import type { Context, Hono } from 'hono';
import type { Db } from '../db.ts';
import type { Hub } from '../hub.ts';
import type { BoardStore, CardRef } from '../kanban/board.ts';
import type { PathGuard } from '../paths.ts';
import type { Autopilot } from '../autopilot/loop.ts';
import type { Shipper } from '../autopilot/ship.ts';
import type { Runner } from '../runner.ts';
import type { DesktopWidget } from '../widget.ts';
import type { Project, Settings } from '../../../shared/types.ts';

/** Clauto's windows on this computer, counted by their live event streams (`/api/events?win=app`). */
export interface AppWindows {
  count: number;
  /** When this server started: for a moment after it, windows that were open are still reconnecting. */
  bootAt: number;
}

export interface RouteDeps {
  app: Hono;
  db: Db;
  hub: Hub;
  store: BoardStore;
  guard: PathGuard;
  autopilot: Autopilot;
  shipper: Shipper;
  runner: Runner;
  widget: DesktopWidget;
  settings: () => Settings;
  /** Send every connected page the state again (debounced). */
  pushState: () => void;
  /** The port `serve` listens on. */
  port: number;
  clientAddr: (c: Context) => string | undefined;
  /** The request comes from this computer or the tailnet. */
  trusted: (c: Context) => boolean;
  /** The request comes from this computer itself. */
  local: (c: Context) => boolean;
  windows: AppWindows;
  /** Stands in for opening Clauto's window in the tests (createApp's `openWindow`). */
  openWindow?: (url: string) => void | Promise<void>;
  /**
   * Run `edit` on the project's board file and answer with the board as it is afterwards: 404 without a board,
   * 409 when the board changed since the page read it or autopilot holds the card, 400 for anything else it throws.
   */
  boardEdit: (c: Context, edit: (file: string, p: Project) => unknown) => Response;
  /** The card a request names by lane, place and title. Throws when it doesn't. */
  cardRef: (v: unknown) => CardRef;
  /** Throws (409) when autopilot is working on the card `ref` points at. */
  assertFree: (file: string, p: Project, ref: CardRef) => void;
}
