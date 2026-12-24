// The floating native popup-menu window (`/popup-menu`): a transparent, frameless OS child window
// opened lazily per workspace window (desktop/popup-menu.ts) so right-click and toolbar web menus
// float directly above live native WebViews without occluding or freezing video playback.
import type { PageProps } from "denext/server";
import { PopupMenuWindow } from "./popup-menu-window.tsx";

export const metadata = { title: "Menu" };

export default function PopupMenuPage(_props: PageProps) {
  return <PopupMenuWindow />;
}
