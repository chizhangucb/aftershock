'use client';

import { useLayoutEffect, useRef, type HTMLAttributes } from 'react';

type Props = Omit<HTMLAttributes<HTMLElement>, 'onInput' | 'children'> & {
  as: 'b' | 'span';
  text: string;
  onText: (text: string) => void;
  spellCheck?: boolean;
};

/**
 * Plain-text editable cell. React never owns the text node: writing it on each render would drop the caret
 * while typing, so the text is only written when it differs from what is on screen.
 */
export function Editable({ as: Tag, text, onText, ...rest }: Props) {
  const ref = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && el.textContent !== text) el.textContent = text;
  }, [text]);
  return <Tag ref={ref} contentEditable="plaintext-only" suppressContentEditableWarning onInput={(e) => onText(e.currentTarget.textContent ?? '')} {...rest} />;
}
