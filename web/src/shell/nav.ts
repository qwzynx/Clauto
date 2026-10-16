/** The four destinations, in the same order everywhere. */
export interface NavItem {
  id: 'dashboard' | 'history' | 'projects' | 'settings';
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
  { id: 'dashboard', href: '#/', match: '', icon: 'home', label: 'Home', short: 'Home' },
  { id: 'projects', href: '#/projects', match: 'projects', icon: 'folder', label: 'Projects', short: 'Projects' },
  { id: 'history', href: '#/history', match: 'history', icon: 'history', label: 'History', short: 'History' },
  { id: 'settings', href: '#/settings', match: 'settings', icon: 'settings', label: 'Settings', short: 'Settings' },
];

export function activeIndex(part: string | undefined): number {
  return NAV.findIndex((n) => n.match === (part === 'runs' ? 'history' : part ?? ''));
}
