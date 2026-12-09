/**
 * The page's side of the `passwords` desktop extension (desktop/passwords.ts), as
 * {@linkcode PasswordsClient}. The import file is picked in the OS open panel and only its handle
 * is sent: the extension reads it. The export's text comes back after the extension's own
 * confirmation and goes straight to the OS save panel. Every call names the window's browser
 * profile (`windowProfile`): its passwords are the ones listed and edited. Client-safe: the
 * extension is imported for its types only.
 *
 * @module
 */

import type { desktopExtension as DesktopExtension } from "denext/desktop/client";
import type { PickedDocument, saveFile as SaveFile } from "denext/mobile";
import type passwordsExtension from "../../desktop/passwords.ts";
import { DEFAULT_PROFILE_ID } from "../web/profiles.ts";
import { EXPORT_NAME, type PasswordsClient } from "./client.ts";

/** The OS panels (denext/mobile), injected so the module stays importable without them. */
export interface PasswordPanels {
  pickDocument(
    options: { types?: readonly string[] },
  ): Promise<PickedDocument | null>;
  saveFile: typeof SaveFile;
}

const CSV_TYPES = ["text/csv", "text/comma-separated-values", "text/plain"];

export function createDesktopPasswords(
  desktopExtension: typeof DesktopExtension,
  panels: PasswordPanels,
): PasswordsClient {
  const ext = desktopExtension<typeof passwordsExtension>("passwords");
  // This window's browser profile (`windowProfile`): every call names it.
  let profile = DEFAULT_PROFILE_ID;
  return {
    confirmsNatively: true,
    list: () => ext.list({ profile }),
    reveal: (id, purpose) => ext.reveal({ id, purpose, profile }),
    update: (id, change) => ext.update({ id, ...change, profile }),
    delete: async (id) => {
      await ext.delete({ id, profile });
    },
    async importPick() {
      const doc = await panels.pickDocument({ types: CSV_TYPES });
      if (!doc) return null;
      if (!doc.handle) throw new Error("the file could not be opened");
      return await ext.importPreview({ handle: doc.handle, profile });
    },
    importCommit: (token) => ext.importCommit({ token, profile }),
    importCancel: async (token) => {
      await ext.importCancel({ token, profile });
    },
    trashImport: (token) => ext.trashImport({ token, profile }),
    async exportCsv() {
      const text = await ext.exportCsv({ profile });
      if (text === null) return null;
      const saved = await panels.saveFile(text, {
        suggestedName: EXPORT_NAME,
        types: ["text/csv"],
      });
      return saved?.name ?? null;
    },
    neverSites: () => ext.neverSites({ profile }),
    removeNever: (origin) => ext.removeNever({ origin, profile }),
    offerToSave: () => ext.offerToSave({ profile }),
    setOfferToSave: (offer) => ext.setOfferToSave({ offer, profile }),
    async windowProfile(id) {
      profile = id;
      await ext.windowProfile({ profile: id });
    },
    autofill: () => ext.autofill({}),
  };
}
