'use client';

import { useEffect, useRef, useState } from 'react';
import { ROBOTS } from '@/lib/domain';
import { THEMES, useActiveTask, useAppState, useDispatch, useRoute, type Route, type Theme } from '@/lib/store';
import { onMenuKey, useMenuFocus } from './menu';
import { StationMenu } from './StationMenu';

const NAV: { route: Route; label: string }[] = [
  { route: 'station', label: 'Station' },
  { route: 'run', label: 'Run' },
  { route: 'review', label: 'Review' },
  { route: 'train', label: 'Train' },
  { route: 'results', label: 'Results' },
];

/** What the theme button shows and says in each of its three states. */
const THEME_LOOK: Record<Theme, { glyph: string; name: string }> = {
  system: { glyph: '◐', name: 'System' },
  light: { glyph: '☀', name: 'Light' },
  dark: { glyph: '☾', name: 'Dark' },
};

export function Header() {
  const route = useRoute();
  const task = useActiveTask();
  const theme = useAppState((s) => s.theme);
  const dispatch = useDispatch();
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  useMenuFocus(open, menu);
  const nextTheme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];

  useEffect(() => {
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    addEventListener('click', close);
    addEventListener('keydown', onKey);
    return () => {
      removeEventListener('click', close);
      removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <header>
      <div className="me">
        <button
          className="logo"
          id="mebtn"
          type="button"
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={(e) => {
            e.nativeEvent.stopPropagation();
            setOpen(!open);
          }}
        >
          {/* The glyphs are drawn, so the name comes from this hidden text instead: one word, matching what is seen. */}
          <span className="sr">AfterShock</span>
          <svg viewBox="0 0 62 70" aria-hidden="true">
            <mask id="lgA">
              <rect width="62" height="70" fill="#fff" />
              <rect x="29.4" y="-1" width="3.2" height="31" fill="#000" />
            </mask>
            <g fill="currentColor" mask="url(#lgA)">
              <polygon points="4,66 9.5,66 31,8.5 31,1.5 27,1.5" />
              <polygon points="27,1.5 35,1.5 58,66 48.5,66 31,13" />
            </g>
            <g fill="currentColor">
              <rect x="19.6" y="42.5" width="19.8" height="5" />
              <rect x="0" y="65.5" width="15.5" height="4.5" />
              <rect x="43" y="65.5" width="19" height="4.5" />
            </g>
          </svg>
          <span aria-hidden="true">fter</span>
          <svg viewBox="0 0 46 70" aria-hidden="true">
            <mask id="lgS">
              <rect width="46" height="70" fill="#fff" />
              <rect x="21" y="-1" width="3.2" height="12" fill="#000" />
              <rect x="21.6" y="59" width="3.2" height="12" fill="#000" />
            </mask>
            <g mask="url(#lgS)">
              <path
                d="M41 17 C38 7 30 3.5 22.5 3.5 C12.5 3.5 6.5 9.5 6.5 18 C6.5 29 16 32.5 24 35 C33 37.8 40.5 42 40.5 52 C40.5 61.5 33 66.5 23.5 66.5 C14 66.5 6.5 61.5 4.5 51"
                fill="none"
                stroke="currentColor"
                strokeWidth="7.2"
              />
            </g>
          </svg>
          <span aria-hidden="true">hock</span>
          <svg className="caret" viewBox="0 0 10 6" aria-hidden="true">
            <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </svg>
        </button>
        {/* The popover holds the menu and, under it, the field that names a new station: a field is not a menu item. */}
        <div className="menu" id="memenu" ref={menu} hidden={!open} onKeyDown={(e) => onMenuKey(e, () => setOpen(false))}>
          <StationMenu open={open}>
            <a role="menuitem" href="#account">
              My account
            </a>
          </StationMenu>
        </div>
      </div>
      <nav>
        {NAV.map((item) => (
          <a key={item.route} href={'#' + item.route} aria-current={route === item.route ? 'page' : undefined}>
            {item.label}
          </a>
        ))}
      </nav>
      {/* Takes no room of its own, so the task line stays where the prototype has it. */}
      <span className="thm">
        <button
          type="button"
          className="iconbtn"
          id="theme"
          data-theme-choice={theme}
          aria-label={`Theme: ${THEME_LOOK[theme].name}. Switch to ${THEME_LOOK[nextTheme].name}`}
          title={`Theme: ${THEME_LOOK[theme].name}`}
          onClick={() => dispatch({ type: 'theme/set', theme: nextTheme })}
        >
          <span aria-hidden="true">{THEME_LOOK[theme].glyph}</span>
        </button>
      </span>
      {/* One string, so the browser shapes it as the single text node the prototype has. */}
      <span className="ds">{`Current task: ${task.name} · ${ROBOTS.so101.name}`}</span>
    </header>
  );
}
