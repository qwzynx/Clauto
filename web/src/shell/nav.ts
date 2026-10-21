/** The destinations, in the same order everywhere. */
export interface NavItem {
  id: 'dashboard' | 'history' | 'projects' | 'insights' | 'settings';
  href: string;
  /** route.parts[0] */
  match: string;
  icon: string;
  /** Full name: palette, tooltips, page titles */
  label: string;
  /** Tab bar and top-bar nav */
  short: string;
}

export const NAV: NavItem[] = [
  { id: 'dashboard', href: '#/', match: '', icon: 'gauge', label: 'Cockpit', short: 'Cockpit' },
  { id: 'projects', href: '#/projects', match: 'projects', icon: 'folder', label: 'Projects', short: 'Projects' },
  { id: 'history', href: '#/history', match: 'history', icon: 'history', label: 'History', short: 'History' },
  { id: 'insights', href: '#/insights', match: 'insights', icon: 'chart', label: 'Insights', short: 'Insights' },
  { id: 'settings', href: '#/settings', match: 'settings', icon: 'settings', label: 'Settings', short: 'Settings' },
];

export function activeIndex(part: string | undefined): number {
  return NAV.findIndex((n) => n.match === (part === 'runs' ? 'history' : part ?? ''));
}
