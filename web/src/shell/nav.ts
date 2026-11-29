/** The destinations, in the same order everywhere. */
export interface NavItem {
  id: 'dashboard' | 'queue' | 'history' | 'projects' | 'insights' | 'settings';
  href: string;
  /** route.parts[0] */
  match: string;
  icon: string;
  /** Full name: palette, tooltips, page titles */
  label: string;
  /** Tab bar and top-bar nav */
  short: string;
  /** In the phone and tablet tab bar (five fit); the rest are a tap away from the Cockpit and the palette. */
  dock: boolean;
}

export const NAV: NavItem[] = [
  { id: 'dashboard', href: '#/', match: '', icon: 'gauge', label: 'Cockpit', short: 'Cockpit', dock: true },
  { id: 'queue', href: '#/queue', match: 'queue', icon: 'runs', label: 'Queue', short: 'Queue', dock: true },
  { id: 'projects', href: '#/projects', match: 'projects', icon: 'folder', label: 'Projects', short: 'Projects', dock: true },
  { id: 'history', href: '#/history', match: 'history', icon: 'history', label: 'Activity', short: 'Activity', dock: true },
  { id: 'insights', href: '#/insights', match: 'insights', icon: 'chart', label: 'Insights', short: 'Insights', dock: false },
  { id: 'settings', href: '#/settings', match: 'settings', icon: 'settings', label: 'Settings', short: 'Settings', dock: true },
];

/** The tab bar's destinations. */
export const DOCK = NAV.filter((n) => n.dock);

/** The destinations in simple mode: no Queue, which is autopilot's. */
export const SIMPLE_NAV = NAV.filter((n) => n.id !== 'queue');
/** Simple mode's tab bar: Insights takes the Queue's place. */
export const SIMPLE_DOCK = SIMPLE_NAV.filter((n) => n.dock || n.id === 'insights');

export const navList = (simple: boolean) => (simple ? SIMPLE_NAV : NAV);
export const dockList = (simple: boolean) => (simple ? SIMPLE_DOCK : DOCK);

export function activeIndex(part: string | undefined, list: NavItem[] = NAV): number {
  return list.findIndex((n) => n.match === (part === 'runs' ? 'history' : part ?? ''));
}
