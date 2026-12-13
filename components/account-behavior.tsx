'use client';

import { useEffect } from 'react';

/** Opens the account menu, moves through it with the arrow keys, and shows times in the viewer's zone. */
export function AccountBehavior() {
  useEffect(() => {
    const clean: Array<() => void> = [];
    document.querySelectorAll('[data-acct]').forEach(root => {
      const button = root.querySelector('[data-acct-btn]');
      const menu = root.querySelector('[data-acct-panel]');
      if (!(button instanceof HTMLButtonElement) || !(menu instanceof HTMLElement)) return;
      const items = () => [...menu.querySelectorAll('[role="menuitem"]')].filter(node => {
        const item = node as HTMLElement;
        return !item.hidden && getComputedStyle(item).display !== 'none';
      }) as HTMLElement[];
      const close = () => {
        menu.hidden = true;
        menu.classList.remove('open');
        button.setAttribute('aria-expanded', 'false');
      };
      const open = () => {
        menu.hidden = false;
        menu.classList.add('open');
        button.setAttribute('aria-expanded', 'true');
      };
      const onButton = () => { if (menu.hidden) open(); else close(); };
      const onKey = (event: KeyboardEvent) => {
        if (menu.hidden) return;
        if (event.key === 'Escape') { close(); button.focus(); return; }
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        const list = items();
        if (!list.length) return;
        event.preventDefault();
        const index = list.indexOf(document.activeElement as HTMLElement);
        const next = event.key === 'ArrowDown' ? (index + 1) % list.length : (index - 1 + list.length) % list.length;
        list[next]?.focus();
      };
      const onAway = (event: MouseEvent) => {
        if (!root.contains(event.target as Node)) close();
      };
      button.addEventListener('click', onButton);
      document.addEventListener('keydown', onKey);
      document.addEventListener('click', onAway);
      clean.push(() => {
        button.removeEventListener('click', onButton);
        document.removeEventListener('keydown', onKey);
        document.removeEventListener('click', onAway);
      });
    });
    document.querySelectorAll('[data-local]').forEach(node => {
      const iso = node.getAttribute('datetime') || '';
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return;
      const mode = node.getAttribute('data-local');
      node.textContent = new Intl.DateTimeFormat(undefined, mode === 'date'
        ? { dateStyle: 'medium' }
        : { dateStyle: 'medium', timeStyle: 'short', timeZoneName: 'short' }).format(date);
    });
    document.querySelectorAll('[data-copy]').forEach(node => {
      const onCopy = () => {
        const value = node.getAttribute('data-copy') || '';
        if (value) void navigator.clipboard?.writeText(value);
      };
      node.addEventListener('click', onCopy);
      clean.push(() => node.removeEventListener('click', onCopy));
    });
    return () => { clean.forEach(fn => fn()); };
  }, []);
  return null;
}
