'use client';

import { useEffect, type KeyboardEvent, type RefObject } from 'react';

const ITEMS = 'button:not([hidden]), a[href], input:not([hidden])';

/**
 * The keys of an open menu: the arrows, Home and End move the focus through its items, and Escape closes it
 * and gives the focus back to the button that opened it, which is the `aria-haspopup` button beside the menu.
 */
export function onMenuKey(e: KeyboardEvent<HTMLElement>, close: () => void) {
  const menu = e.currentTarget;
  if (e.key === 'Escape') {
    e.stopPropagation();
    close();
    focusMenuButton(menu);
    return;
  }
  // In the name field of a dropdown, Home and End belong to the text.
  if ((e.target as Element).matches('input') && (e.key === 'Home' || e.key === 'End')) return;
  const items = [...menu.querySelectorAll<HTMLElement>(ITEMS)];
  const at = items.indexOf(document.activeElement as HTMLElement);
  const to = { ArrowDown: (at + 1) % items.length, ArrowUp: (at - 1 + items.length) % items.length, Home: 0, End: items.length - 1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  items[to]?.focus();
}

/** A pick closes the menu, which hides the item that had the focus; the focus goes back to the button that opened the menu. */
export const focusMenuButton = (menu: HTMLElement) => menu.parentElement?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();

/** Moves the focus into a menu when it opens: to the checked item, or else the first one. */
export function useMenuFocus(open: boolean, menu: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (open) (menu.current?.querySelector<HTMLElement>('[aria-checked="true"]') ?? menu.current?.querySelector<HTMLElement>(ITEMS))?.focus();
  }, [open, menu]);
}
