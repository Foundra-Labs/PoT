import { lookupFromSearch } from './lookup-links.mjs';

export const titles = {
  home: 'Live wire', receipt: 'Published receipt', rankings: 'Leaderboards', kols: 'KOL wallets', styles: 'Trader styles',
  market: 'Market scanner', tokens: 'Ranked reports', bonded: 'Launches', deployers: 'Deployers', daily: 'Daily scan',
  terminal: 'Case lookup', explorer: 'Wallet connections', launch: 'Launch receipts',
  saved: 'Saved cases', runners: 'Token watchlist',
  overview: 'Token overview', chart: 'Pool chart', account: 'Account', portfolio: 'Portfolio', credits: 'Plans & credits',
  support: 'Support', operations: 'Data & settings', method: 'Methodology', admin: 'Admin panel',
  early: 'Early pools',
} as const;
export type View = keyof typeof titles;

/** Labels in the investigation desk. Screen titles stay on the pages themselves. */
export const navLabels: Partial<Record<View, string>> = {
  terminal: 'Token report',
  launch: 'Launch / supply',
  rankings: 'Holders',
  explorer: 'Wallet timeline',
  saved: 'Case files',
  receipt: 'Receipts',
  runners: 'Watchlist',
  credits: 'Pricing',
  bonded: 'New launches',
};
export const labelFor = (view: View) => navLabels[view] ?? titles[view];

type Section = {
  label: string;
  home: View;
  pages: readonly View[];
  detail?: readonly View[];
};
export type NavItem = { view: View; label: string } | { href: string; label: string };

export const sections: readonly Section[] = [
  {
    label: 'Investigate',
    home: 'terminal',
    pages: ['terminal', 'launch', 'rankings', 'explorer'],
    detail: ['overview', 'chart', 'market', 'bonded', 'kols', 'deployers', 'daily', 'tokens', 'styles'],
  },
  { label: 'Evidence', home: 'saved', pages: ['saved', 'receipt'], detail: ['runners'] },
  {
    label: 'Account',
    home: 'account',
    pages: ['account', 'credits'],
    detail: ['portfolio', 'support', 'operations', 'method'],
  },
];

/** Primary Investigate tools, in desk order. Buyer overlap is its own page. */
export const investigateLinks: readonly NavItem[] = [
  { view: 'terminal', label: 'Token report' },
  { view: 'launch', label: 'Launch / supply' },
  { view: 'rankings', label: 'Holders' },
  { href: '/mint-investigation', label: 'Buyer overlap' },
  { view: 'explorer', label: 'Wallet timeline' },
];

export const utilities = [
  { label: 'More investigation', pages: ['market', 'bonded', 'kols', 'deployers', 'daily', 'tokens', 'styles', 'runners'] as const },
  { label: 'Account', pages: ['portfolio', 'support', 'operations', 'method', 'admin'] as const },
] as const;

export const sectionFor = (view: View) => sections.find(section => section.pages.includes(view) || section.detail?.includes(view));
export const hrefFor = (view: View) => view === 'home' ? '/' : view === 'admin' ? '/admin' : '/?view=' + view;

export function viewOf(search: string): View {
  if (lookupFromSearch(search)) return 'terminal';
  const params = new URLSearchParams(search);
  const name = params.get('view');
  if (name === 'bonded') {
    const tab = params.get('tab');
    if (tab === 'scan' || tab === 'ranked') return 'tokens';
    if (tab === 'watch') return 'runners';
  }
  if (name === 'watchlist') return 'saved';
  if (name === 'investigate' || name === 'evidence') return 'launch';
  if (name && Object.hasOwn(titles, name)) return name as View;
  return params.has('wallet') ? 'explorer' : 'home';
}

export function subnavFor(section: Section): readonly NavItem[] {
  if (section.label === 'Investigate') return investigateLinks;
  return section.pages.map(view => ({ view, label: labelFor(view) }));
}
