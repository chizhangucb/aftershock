'use client';

import { useEffect, useRef } from 'react';
import { onMenuKey, useMenuFocus } from '../../menu';

/** Which dropdown is meant: the pack selector, the failure reason, or the subtask of segment n. */
export type MenuKey = 'pack' | 'r' | number;

export const Caret = () => (
  <svg className="caret" viewBox="0 0 10 6" aria-hidden="true">
    <path d="M1 1l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
  </svg>
);

interface Props {
  k: 'r' | number;
  val: string | undefined;
  opts: readonly string[];
  /** "Add subtask" or "Add reason". */
  add: string;
  empty: string;
  open: boolean;
  /** The "+ Add" button has been swapped for the name input. */
  adding: boolean;
  onToggle: () => void;
  onAdd: () => void;
  onPick: (value: string) => void;
  onCancel: () => void;
}

/** The small dropdown of the edit panel, used for subtask names and failure reasons. */
export function Dropdown({ k, val, opts, add, empty, open, adding, onToggle, onAdd, onPick, onCancel }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useMenuFocus(open && !adding, menu);
  useEffect(() => {
    if (adding) input.current?.focus();
  }, [adding]);

  return (
    <div className="me">
      <button
        type="button"
        className="rsel"
        data-dd={k}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => {
          e.nativeEvent.stopPropagation();
          onToggle();
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' && !open) {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        {(val || empty) + ' '}
        <Caret />
      </button>
      <div className="menu dmenu" role="menu" ref={menu} hidden={!open} onKeyDown={(e) => onMenuKey(e, onToggle)}>
        {opts.map((t) => (
          <button key={t} type="button" role="menuitemradio" aria-checked={t === val} data-k={k} data-v={t} onClick={() => onPick(t)}>
            {t + (t === val ? ' ✓' : '')}
          </button>
        ))}
        <button
          type="button"
          className="addr"
          hidden={adding}
          onClick={(e) => {
            e.nativeEvent.stopPropagation();
            onAdd();
          }}
        >
          {'+ ' + add}
        </button>
        <input
          ref={input}
          className="newr"
          data-k={k}
          placeholder={add.replace('Add ', 'New ')}
          hidden={!adding}
          onClick={(e) => e.nativeEvent.stopPropagation()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              // The focus goes back to the dropdown's button after a pick; without this the same Enter would press that button.
              e.preventDefault();
              const v = e.currentTarget.value.trim();
              if (v) onPick(v);
              else onCancel();
            }
            if (e.key === 'Escape') onCancel();
          }}
        />
      </div>
    </div>
  );
}
