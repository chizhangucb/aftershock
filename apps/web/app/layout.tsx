import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { THEME_STORAGE_KEY } from '@/lib/store/state';
import '../styles/tokens.css';
import '../styles/app.css';

export const metadata: Metadata = { title: 'AfterShock' };

// The starting value of --drive. Once the app is up, the shell keeps this meta tag on the current mode color.
export const viewport: Viewport = { themeColor: '#4f7be8' };

// Runs before the first paint: a viewer who chose Light or Dark never sees the device's scheme first.
// The key and the values are those of THEME_STORAGE_KEY and THEMES in lib/store/state.ts; "system" sets nothing.
const THEME_SCRIPT = `try{var t=localStorage.getItem(${JSON.stringify(THEME_STORAGE_KEY)});if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // The script sets data-theme before React hydrates, so the attribute differs from the server's markup on purpose.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
