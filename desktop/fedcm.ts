// Qutty's FedCM (Continue with Google / Federated Credential Management) desktop extension.
//
// Installs Qutty as the browser-role FedCM account chooser (`host.setFedcmHandler`) on runtimes
// and web view backends that support isolated-world FedCM (WKWebView on macOS, WebKitGTK on Linux;
// Denext 4.28.0 / runtime 3.0.0-denext.44). Every prompt is an OS-native confirmation dialog owned
// by the requesting window (`host.confirm`), and sign-in-needed flows open the provider's login
// URL in a new web tile of that same window (sharing its profile/partition) via `dockCommands`.

import {
  defineDesktopExtension,
  type DesktopExtensionHost,
  fedcmCapabilities,
} from "denext/desktop";
import { FedcmCoordinator } from "../lib/web/fedcm.ts";
import { dockCommands } from "./dock-menu.ts";

/** Install Qutty's FedCM handler onto `host`; returns teardown (no-op when unsupported). */
export function installFedcm(
  host: Pick<
    DesktopExtensionHost,
    "confirm" | "setFedcmHandler" | "onFedcmCancel" | "onFedcmRefused"
  >,
  opts: {
    capable?: boolean;
    openLoginUrl?: (windowId: string, url: string) => void;
  } = {},
): () => void {
  const capable = opts.capable ?? fedcmCapabilities().isolatedWorld;
  if (!capable) return () => {};

  const coordinator = new FedcmCoordinator({
    confirm: (options) => host.confirm(options),
    openLoginUrl: opts.openLoginUrl ?? ((windowId, url) => {
      if (windowId) dockCommands.push(windowId, { openUrl: url });
    }),
  });

  const installed = host.setFedcmHandler((req) => coordinator.handle(req));
  if (!installed) return () => {};

  const offCancel = host.onFedcmCancel(({ id }) => coordinator.cancel(id));
  const offRefused = host.onFedcmRefused(({ kind }) => {
    // Never log request IDs, origins, or account details — only the kind for diagnostics.
    console.warn(`fedcm: runtime refused answer for ${kind} request`);
  });

  return () => {
    offCancel();
    offRefused();
    host.setFedcmHandler(null);
  };
}

export default defineDesktopExtension({
  name: "fedcm",
  methods: {},
  setup: (host) => installFedcm(host),
});
