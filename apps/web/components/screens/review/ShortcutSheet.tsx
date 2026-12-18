'use client';

import { useEffect, useRef } from 'react';
import { SHORTCUTS, SHORTCUT_GROUPS } from '@/lib/domain';

/**
 * The list of Review keys, drawn from the same table the key handler reads.
 * A modal `<dialog>`: the browser keeps the focus inside it, closes it on Escape and gives the focus back to where it was.
 */
export function ShortcutSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      className="sheet"
      id="sheet"
      ref={dialog}
      aria-labelledby="sheet-title"
      onClose={(e) => {
        // The browser reports a close a moment after it happens. If the sheet has been opened again by then, that report is stale.
        if (!e.currentTarget.open) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === '?') {
          e.preventDefault();
          onClose();
        }
        // A modal dialog lets Tab leave for the browser's own controls; here it goes round inside the sheet.
        if (e.key === 'Tab') {
          const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('button, [href], [tabindex]')];
          const at = stops.indexOf(document.activeElement as HTMLElement);
          e.preventDefault();
          stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length]?.focus();
        }
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the dialog element itself.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="sheet-head">
        <h2 id="sheet-title">Keyboard shortcuts</h2>
        <button type="button" className="iconbtn" id="sheet-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="sheet-body">
        {SHORTCUT_GROUPS.map((group) => (
          <table key={group}>
            <caption>{group}</caption>
            <tbody>
              {SHORTCUTS.filter((s) => s.group === group).map((s) => (
                <tr key={s.show}>
                  <th scope="row">
                    <kbd>{s.show}</kbd>
                  </th>
                  <td>{s.does}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
    </dialog>
  );
}
