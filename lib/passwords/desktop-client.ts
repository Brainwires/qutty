/**
 * The page's side of the `passwords` desktop extension (desktop/passwords.ts), as
 * {@linkcode PasswordsClient}. The import file is picked in the OS open panel and only its handle
 * is sent: the extension reads it. The export's text comes back after the extension's own
 * confirmation and goes straight to the OS save panel. Client-safe: the extension is imported for
 * its types only.
 *
 * @module
 */

import type { desktopExtension as DesktopExtension } from "denext/desktop/client";
import type { PickedDocument, saveFile as SaveFile } from "denext/mobile";
import type passwordsExtension from "../../desktop/passwords.ts";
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
  return {
    confirmsNatively: true,
    list: () => ext.list({}),
    reveal: (id, purpose) => ext.reveal({ id, purpose }),
    update: (id, change) => ext.update({ id, ...change }),
    delete: async (id) => {
      await ext.delete({ id });
    },
    async importPick() {
      const doc = await panels.pickDocument({ types: CSV_TYPES });
      if (!doc) return null;
      if (!doc.handle) throw new Error("the file could not be opened");
      return await ext.importPreview({ handle: doc.handle });
    },
    importCommit: (token) => ext.importCommit({ token }),
    importCancel: async (token) => {
      await ext.importCancel({ token });
    },
    trashImport: (token) => ext.trashImport({ token }),
    async exportCsv() {
      const text = await ext.exportCsv({});
      if (text === null) return null;
      const saved = await panels.saveFile(text, {
        suggestedName: EXPORT_NAME,
        types: ["text/csv"],
      });
      return saved?.name ?? null;
    },
    neverSites: () => ext.neverSites({}),
    removeNever: (origin) => ext.removeNever({ origin }),
    offerToSave: () => ext.offerToSave({}),
    setOfferToSave: (offer) => ext.setOfferToSave({ offer }),
  };
}
