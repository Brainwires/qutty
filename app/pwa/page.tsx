// Standalone installed PWA window (`/pwa?id=<pwaId>`): minimal native-integrated app chrome
// with the app's theme color, navigation controls, and full-bleed embedded WebView sharing the
// user's Qutty browser profile cookies, logins, and passkeys.
import type { PageProps } from "denext/server";
import { PwaWindow } from "./pwa-window.tsx";
import { FRAME_SRC } from "../../lib/web/url.ts";

export const metadata = { title: "Web App" };

export const csp = {
  frameSrc: [...FRAME_SRC],
};

export default function PwaPage(_props: PageProps) {
  return <PwaWindow />;
}
