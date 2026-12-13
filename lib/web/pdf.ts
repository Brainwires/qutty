/**
 * Save Page as PDF helpers: safe filename suggestion and chunked base64 encoding for Denext's
 * `saveFile(data, { encoding: "base64", types: ["application/pdf"] })`.
 *
 * Pure and client-safe.
 *
 * @module
 */

import { fileUrlLabel, isLocalHtmlFileUrl } from "./file-url.ts";
import { hostLabel } from "./url.ts";

/** Turn a web tile's title and URL into a clean `.pdf` filename for the OS save panel. */
export function suggestedPdfFilename(title: string, url: string): string {
  const raw = title.trim() ||
    (isLocalHtmlFileUrl(url)
      ? fileUrlLabel(url).replace(/\.[^.]+$/, "")
      : hostLabel(url)) ||
    "page";
  const cleaned = raw
    // deno-lint-ignore no-control-regex -- strip control chars from filenames
    .replace(/[\x00-\x1f<>:"/\\|?*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 100)
    .trim();
  const base = cleaned || "page";
  return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
}

/** Encode arbitrary `Uint8Array` bytes to base64 in safe chunks (never overflows call stack). */
export function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  const CHUNK = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}
