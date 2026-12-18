'use client';

import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';

type Props = Omit<HTMLAttributes<HTMLSpanElement>, 'children' | 'onInput' | 'onBlur' | 'contentEditable'> & {
  value: string;
  onEdit: (text: string) => void;
  spellCheck?: boolean;
};

/**
 * A plain-text editable span, as the prototype's contenteditable="plaintext-only" spans.
 * React never renders the text, because rewriting it during typing would move the caret.
 * The stored value is written back whenever the span does not have focus, and when it loses focus.
 */
export function Editable({ value, onEdit, ...rest }: Props) {
  const ref = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && document.activeElement !== el && el.textContent !== value) el.textContent = value;
  });
  return (
    <span
      {...rest}
      ref={ref}
      contentEditable="plaintext-only"
      suppressContentEditableWarning
      onInput={(e) => onEdit(e.currentTarget.textContent ?? '')}
      onBlur={(e) => {
        if (e.currentTarget.textContent !== value) e.currentTarget.textContent = value;
      }}
    />
  );
}
