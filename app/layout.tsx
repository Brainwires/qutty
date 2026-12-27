// Root layout — denext supplies <html>/<head>/<body>; the app paints the whole window itself.
import type { LayoutProps } from "denext/server";

// The built-in skins' stylesheets come after the app's own, each scoped under
// `:root[data-skin="<id>"]` (lib/skins/builtin.ts), so they do nothing until that skin is picked.
export const metadata = {
  title: "Qutty",
  description: "A terminal workspace that sizes tiles by recency.",
  head:
    `<style>:where(html:not([data-floating]):not([data-floating-menu]):not(:has(.floating-companion)):not(:has(.floating-popup-menu))),:where(html:not([data-floating]):not([data-floating-menu]):not(:has(.floating-companion)):not(:has(.floating-popup-menu)) body){background:#0d1015;color-scheme:dark}@media(prefers-color-scheme:light){:where(html:not([data-floating]):not([data-floating-menu]):not(:has(.floating-companion)):not(:has(.floating-popup-menu))),:where(html:not([data-floating]):not([data-floating-menu]):not(:has(.floating-companion)):not(:has(.floating-popup-menu)) body){background:#f5f6f8;color-scheme:light}}</style><link rel="icon" type="image/png" href="/favicon.png"><link rel="preload" href="/fonts/Inter-Variable.woff2" as="font" type="font/woff2" crossorigin><link rel="preload" href="/fonts/JetBrainsMono-Variable.woff2" as="font" type="font/woff2" crossorigin><link rel="stylesheet" href="/xterm.css"><link rel="stylesheet" href="/styles.css"><link rel="stylesheet" href="/skins/classic/skin.css">`,
};

export default function RootLayout({ children }: LayoutProps) {
  return <>{children}</>;
}
