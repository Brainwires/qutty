/**
 * Pure, DOM-free, UTF-8 safe instant selection transforms (Base64, URL, JSON, JWT).
 *
 * Client-safe and zero runtime dependencies outside standard Web APIs
 * (`TextEncoder`, `TextDecoder`, `btoa`, `atob`).
 *
 * @module
 */

export type TextTransformId =
  | "base64-encode"
  | "base64-decode"
  | "url-encode"
  | "url-decode"
  | "json-pretty"
  | "json-minify"
  | "jwt-decode";

export interface TextTransformDef {
  readonly id: TextTransformId;
  readonly label: string;
  readonly kind: "encode" | "decode" | "format";
}

export type TextTransformResult =
  | { readonly ok: true; readonly output: string }
  | { readonly ok: false; readonly error: string };

/** Ordered registry of all supported selection transforms. */
export const TEXT_TRANSFORMS: readonly TextTransformDef[] = [
  { id: "jwt-decode", label: "Decode JWT", kind: "decode" },
  { id: "json-pretty", label: "Pretty-Print JSON", kind: "format" },
  { id: "json-minify", label: "Minify JSON", kind: "format" },
  { id: "base64-decode", label: "Base64 Decode", kind: "decode" },
  { id: "url-decode", label: "URL Decode", kind: "decode" },
  { id: "base64-encode", label: "Base64 Encode", kind: "encode" },
  { id: "url-encode", label: "URL Encode", kind: "encode" },
];

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function encodeBase64Utf8(input: string): string {
  const bytes = utf8Encoder.encode(input);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    for (let j = 0; j < slice.length; j++) {
      binary += String.fromCharCode(slice[j]);
    }
  }
  return btoa(binary);
}

function decodeBase64Utf8(input: string): TextTransformResult {
  const compact = input.trim().replace(/[\r\n]+/g, "");
  if (compact.length === 0) {
    return { ok: false, error: "Input is empty" };
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
    return { ok: false, error: "Invalid Base64 characters" };
  }
  if (compact.includes("=") && compact.length % 4 !== 0) {
    return { ok: false, error: "Invalid Base64 padding" };
  }
  const rem = compact.length % 4;
  if (rem === 1) {
    return { ok: false, error: "Invalid Base64 length" };
  }
  // Reject mixed standard (+/) and URL-safe (-_) alphabets.
  if (/[+/]/.test(compact) && /[-_]/.test(compact)) {
    return { ok: false, error: "Mixed standard and URL-safe Base64 alphabets" };
  }
  let normalized = compact.replaceAll("-", "+").replaceAll("_", "/");
  if (rem === 2) normalized += "==";
  else if (rem === 3) normalized += "=";

  try {
    const binary = atob(normalized);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return { ok: true, output: utf8Decoder.decode(bytes) };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error
        ? `Invalid Base64/UTF-8: ${err.message}`
        : "Invalid Base64 input",
    };
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const JWT_TIMESTAMP_CLAIMS = ["exp", "iat", "nbf"] as const;

function decodeJwt(input: string): TextTransformResult {
  const trimmed = input.trim();
  const parts = trimmed.split(".");
  if (parts.length !== 2 && parts.length !== 3) {
    return {
      ok: false,
      error: "Not a valid JWT (expected 2 or 3 dot-separated segments)",
    };
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg) {
    return { ok: false, error: "JWT header or payload segment is empty" };
  }
  if (
    sigSeg !== undefined &&
    sigSeg.length > 0 &&
    !/^[A-Za-z0-9+/_-]+={0,2}$/.test(sigSeg)
  ) {
    return { ok: false, error: "Invalid JWT signature segment" };
  }

  const headerDec = decodeBase64Utf8(headerSeg);
  if (!headerDec.ok) {
    return { ok: false, error: `Invalid JWT header: ${headerDec.error}` };
  }
  const payloadDec = decodeBase64Utf8(payloadSeg);
  if (!payloadDec.ok) {
    return { ok: false, error: `Invalid JWT payload: ${payloadDec.error}` };
  }

  let header: unknown;
  let payload: unknown;
  try {
    header = JSON.parse(headerDec.output);
  } catch {
    return { ok: false, error: "JWT header is not valid JSON" };
  }
  try {
    payload = JSON.parse(payloadDec.output);
  } catch {
    return { ok: false, error: "JWT payload is not valid JSON" };
  }

  if (!isPlainRecord(header) || !isPlainRecord(payload)) {
    return { ok: false, error: "JWT header and payload must be JSON objects" };
  }

  const timestamps: Record<string, string> = {};
  for (const claim of JWT_TIMESTAMP_CLAIMS) {
    const val = payload[claim];
    if (typeof val === "number" && Number.isFinite(val)) {
      const date = new Date(val * 1000);
      if (!Number.isNaN(date.getTime())) {
        timestamps[claim] = date.toISOString();
      }
    }
  }

  const decoded: Record<string, unknown> = {
    header,
    payload,
    ...(Object.keys(timestamps).length > 0 ? { timestamps } : {}),
  };

  return { ok: true, output: JSON.stringify(decoded, null, 2) };
}

/** Apply a single named text transform to `input`. */
export function applyTextTransform(
  id: TextTransformId,
  input: string,
): TextTransformResult {
  switch (id) {
    case "base64-encode": {
      try {
        return { ok: true, output: encodeBase64Utf8(input) };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Base64 encode failed",
        };
      }
    }
    case "base64-decode":
      return decodeBase64Utf8(input);
    case "url-encode": {
      try {
        return { ok: true, output: encodeURIComponent(input) };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "URL encode failed",
        };
      }
    }
    case "url-decode": {
      try {
        return { ok: true, output: decodeURIComponent(input) };
      } catch {
        return { ok: false, error: "Malformed percent-encoding" };
      }
    }
    case "json-pretty": {
      try {
        return { ok: true, output: JSON.stringify(JSON.parse(input), null, 2) };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid JSON",
        };
      }
    }
    case "json-minify": {
      try {
        return { ok: true, output: JSON.stringify(JSON.parse(input)) };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Invalid JSON",
        };
      }
    }
    case "jwt-decode":
      return decodeJwt(input);
  }
}

function hasControlChars(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) ||
      code === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

function looksLikeBase64(input: string): boolean {
  const compact = input.trim().replace(/[\r\n]+/g, "");
  if (compact.length < 4) return false;
  // Avoid false positives on plain lowercase words or pure numbers.
  if (/^[a-z]+$/.test(compact) || /^[0-9]+$/.test(compact)) return false;
  const decoded = decodeBase64Utf8(compact);
  if (!decoded.ok || decoded.output.length === 0) return false;
  if (hasControlChars(decoded.output)) return false;
  return true;
}

function looksLikeJsonContainer(input: string): boolean {
  const trimmed = input.trim();
  if (
    !(trimmed.startsWith("{") && trimmed.endsWith("}")) &&
    !(trimmed.startsWith("[") && trimmed.endsWith("]"))
  ) {
    return false;
  }
  try {
    JSON.parse(trimmed);
    return true;
  } catch {
    return false;
  }
}

function looksLikeUrlEncoded(input: string): boolean {
  if (!/%[0-9A-Fa-f]{2}/.test(input)) return false;
  return applyTextTransform("url-decode", input).ok;
}

/**
 * Return the subset of transforms that make sense for `input`.
 * Encode transforms are always offered; decode/format transforms are included
 * only when `input` matches their format.
 */
export function applicableTransforms(input: string): TextTransformDef[] {
  const isJwt = input.includes(".") && decodeJwt(input).ok;
  const isJson = !isJwt && looksLikeJsonContainer(input);
  const isBase64 = !isJwt && !isJson && looksLikeBase64(input);
  const isUrlEncoded = looksLikeUrlEncoded(input);

  return TEXT_TRANSFORMS.filter((def) => {
    if (def.kind === "encode") return true;
    switch (def.id) {
      case "jwt-decode":
        return isJwt;
      case "json-pretty":
      case "json-minify":
        return isJson;
      case "base64-decode":
        return isBase64;
      case "url-decode":
        return isUrlEncoded;
      default:
        return false;
    }
  });
}
