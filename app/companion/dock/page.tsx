// The companion's dock over a web tile (`/companion/dock`): a Server Component shell around the
// floating companion's island in its dock mode (app/companion/floating-companion.tsx `dock`). The
// app opens one per workspace window whose companion sits over a native web tile
// (desktop/companion-dock.ts); it is never a workspace.
import type { PageProps } from "denext/server";
import { FloatingCompanion } from "../floating-companion.tsx";

export const metadata = { title: "Companion" };

export default function CompanionDockPage(_props: PageProps) {
  return <FloatingCompanion dock />;
}
