import type { Metadata, Viewport } from 'next';
import { Assistant, Heebo } from 'next/font/google';

import './globals.css';

import { DisplayModeBar } from '@/components/display-mode-bar';

/**
 * The two families of the design language (Main.html): Heebo carries
 * headings, buttons, labels and numbers; Assistant carries body text. Loaded
 * through next/font so the browser gets self-hosted, subsetted files, and
 * exposed as CSS variables that the tokens' theme.css picks up.
 */
const heebo = Heebo({
  weight: ['500', '700', '800'],
  subsets: ['hebrew', 'latin'],
  variable: '--font-heebo',
  display: 'swap',
});

const assistant = Assistant({
  weight: ['400', '600', '700'],
  subsets: ['hebrew', 'latin'],
  variable: '--font-assistant',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'ארגמן — ניהול',
  description: 'מערכת ניהול השירות של ארגמן',
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="he" dir="rtl" className={`${heebo.variable} ${assistant.variable}`}>
      <body>
        {/* Display mode's constant mark (finding 20): above every surface. */}
        <DisplayModeBar />
        {children}
      </body>
    </html>
  );
}
