import type { CSSProperties } from 'react';

// The gate card's look (styles/gate.css), written inline because this page stands in for the whole app and uses none of its screens.
const page: CSSProperties = { minHeight: '100vh', display: 'grid', placeItems: 'center', padding: '0 16px', background: 'var(--bg)', color: 'var(--gate-ink)' };
const card: CSSProperties = { width: 'min(320px, 100%)', display: 'grid', gap: 12, padding: 28, background: 'var(--panel)', border: '1px solid var(--gate-line)', borderRadius: 14 };
const name: CSSProperties = { fontSize: 20, fontWeight: 500 };

/** Shown in place of the app when it cannot be shown: no database to read it from, no page at the address, or a page that failed. */
export function NoDatabase({ reason, link }: { reason: string; link?: { href: string; text: string } }) {
  return (
    <main style={page}>
      <div style={card} role="alert">
        <b style={name}>AfterShock</b>
        <span>{reason}</span>
        {/* A plain link: it loads the page afresh, which is the point after a failure. */}
        {link && <a href={link.href} style={{ color: 'var(--accent)' }}>{link.text}</a>}
      </div>
    </main>
  );
}
