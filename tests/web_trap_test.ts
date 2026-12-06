// The web API trap (diagnostics only; docs/web-trap.md): its record's sanitizers and verdicts,
// and the trap script itself, run in a worker (it patches globals) with a stand-in document.

import { assert, assertEquals, assertMatch } from "@std/assert";
import {
  classifyPage,
  sanitizeHeaders,
  sanitizeUrl,
} from "../lib/web/trap/record.ts";
import { trapReadScript, trapScript } from "../lib/web/trap/trap-script.ts";

Deno.test("headers: secrets keep only their presence, unlisted values their length", () => {
  const h = sanitizeHeaders({
    "User-Agent": "Mozilla/5.0 X",
    Cookie: "SID=secret",
    "x-client-data": "CJa2yQE=",
    "sec-ch-ua": '"Chromium";v="140"',
    ":authority": "accounts.google.com",
  });
  assertEquals(h, {
    "user-agent": "Mozilla/5.0 X",
    cookie: "<present>",
    "x-client-data": "<8 chars>",
    "sec-ch-ua": '"Chromium";v="140"',
  });
});

Deno.test("urls: flow and error flags kept, tokens reduced to a length", () => {
  assertEquals(
    sanitizeUrl(
      "https://accounts.google.com/signin/oauth/error?authError=ZGlzYWxsb3dlZA&TL=abcdef&flowName=GeneralOAuthFlow#frag",
    ),
    "https://accounts.google.com/signin/oauth/error?authError=ZGlzYWxsb3dlZA&TL=<6>&flowName=GeneralOAuthFlow#<4>",
  );
});

Deno.test("verdicts: blocked, sign-in, error", () => {
  const base = {
    url: "https://accounts.google.com/v3/signin/identifier",
    title: "Sign in - Google Accounts",
    text: "",
    headings: [],
    identifierField: false,
    passwordField: false,
    errorCodes: [],
  };
  assertEquals(
    classifyPage({
      ...base,
      text: "Error 403: disallowed_useragent",
    }).verdict,
    "blocked",
  );
  assertEquals(
    classifyPage({ ...base, identifierField: true }).verdict,
    "signin",
  );
  assertEquals(
    classifyPage({
      ...base,
      text: "Something went wrong. Make sure Bluetooth is on",
    }).verdict,
    "error",
  );
});

Deno.test("the trap records probes and its wrappers still look native", async () => {
  const secret = "secret-event";
  const code = `
globalThis.document = new EventTarget();
// A worker's navigator is a WorkerNavigator: the window's name for it.
globalThis.Navigator = Object.getPrototypeOf(navigator).constructor;
const original = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent").get;
const originalText = Function.prototype.toString.call(original);
${trapScript(secret)}
const ua = navigator.userAgent;
navigator.hardwareConcurrency;
navigator.hardwareConcurrency;
Object.keys(navigator);
const getter = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent").get;
const text = Function.prototype.toString.call(getter);
const toStringText = Function.prototype.toString.call(Function.prototype.toString);
const read = JSON.parse(eval(${JSON.stringify(trapReadScript(secret))}));
postMessage({ ua, text, originalText, name: getter.name, originalName: original.name,
  wrapped: getter !== original, toStringText, read });
`;
  const url = URL.createObjectURL(
    new Blob([code], { type: "application/javascript" }),
  );
  const worker = new Worker(url, { type: "module" });
  try {
    const got = await new Promise<
      {
        ua: string;
        text: string;
        originalText: string;
        name: string;
        originalName: string;
        wrapped: boolean;
        toStringText: string;
        read: { api: string; kind: string; count: number; value: unknown }[];
      }
    >((resolve, reject) => {
      worker.onmessage = (e) => resolve(e.data);
      worker.onerror = (e) => {
        e.preventDefault();
        reject(new Error(e.message));
      };
    });
    assertEquals(got.ua, navigator.userAgent);
    // The getter is replaced, yet reads as the original (Deno's own getters are JS, not native).
    assert(got.wrapped);
    assertEquals(got.text, got.originalText);
    assertEquals(got.name, got.originalName);
    assertMatch(
      got.toStringText,
      /function toString\(\) \{ \[native code\] \}/,
    );
    const find = (api: string, kind: string) =>
      got.read.find((p) => p.api === api && p.kind === kind);
    assertEquals(
      find("Navigator.userAgent", "get")?.value,
      navigator.userAgent,
    );
    assertEquals(find("Navigator.hardwareConcurrency", "get")?.count, 2);
    assert(find("navigator", "keys"), JSON.stringify(got.read));
    // The page asked whether a wrapper is native: logged, named after the original.
    assert(
      got.read.some((p) =>
        p.kind === "toString" && p.api.startsWith("toString(")
      ),
    );
  } finally {
    worker.terminate();
    URL.revokeObjectURL(url);
  }
});
