// lib/passwords/csv.ts: each password manager's export (tests/fixtures/passwords/), told apart by
// its header; malformed rows skipped with a line and a reason but never a value; Qutty's export.

import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  CsvImportError,
  detectFormat,
  exportCsv,
  parseCsv,
  parseImport,
} from "../lib/passwords/csv.ts";
import { fixture } from "./passwords_helpers.ts";

const brief = (text: string) => {
  const parsed = parseImport(text);
  return {
    format: parsed.format,
    rows: parsed.rows.map((
      r,
    ) => [r.origin, r.username, r.password, r.note ?? ""]),
    skipped: parsed.skipped.map((s) => `${s.line} ${s.reason}`),
  };
};

Deno.test("parseCsv: quotes, doubled quotes, CRLF, line breaks in a field, a BOM", () => {
  assertEquals(
    parseCsv('﻿a,b\r\n"x,1","say ""hi"""\r\n"two\nlines",z\n\n').map((
      r,
    ) => [r.line, r.fields]),
    [
      [1, ["a", "b"]],
      [2, ["x,1", 'say "hi"']],
      [3, ["two\nlines", "z"]],
    ],
  );
  assertThrows(() => parseCsv('a,"open\n'), CsvImportError);
});

Deno.test("detectFormat: by header, whatever the case and order", () => {
  assertEquals(
    detectFormat(["name", "url", "username", "password", "note"]),
    "chrome",
  );
  assertEquals(detectFormat(["name", "url", "username", "password"]), "chrome");
  assertEquals(
    detectFormat(["Title", "URL", "Username", "Password", "Notes", "OTPAuth"]),
    "safari",
  );
  assertEquals(
    detectFormat([
      "url",
      "username",
      "password",
      "httpRealm",
      "formActionOrigin",
      "guid",
    ]),
    "firefox",
  );
  assertEquals(
    detectFormat([
      "Title",
      "Url",
      "Username",
      "Password",
      "OTPAuth",
      "Favorite",
      "Archived",
      "Tags",
      "Notes",
    ]),
    "1password",
  );
  assertEquals(
    detectFormat(["title", "website", "username", "password", "notes"]),
    "1password",
  );
  assertEquals(
    detectFormat([
      "folder",
      "favorite",
      "type",
      "name",
      "notes",
      "fields",
      "reprompt",
      "login_uri",
      "login_username",
      "login_password",
      "login_totp",
    ]),
    "bitwarden",
  );
  assertEquals(detectFormat(["a", "b"]), null);
  assertEquals(detectFormat(["url", "user", "pass"]), null);
});

Deno.test("Chrome: rows, a quoted password, android and empty-password rows skipped", () => {
  assertEquals(brief(fixture("chrome.csv")), {
    format: "chrome",
    rows: [
      ["https://example.com", "ada@example.com", "Fixture-Pass-1", ""],
      ["https://git.example.org", "ada", 'Fixture,Pass"2', "Work account"],
    ],
    skipped: ["4 not-web", "5 no-password"],
  });
});

Deno.test("Edge: Chrome's format", () => {
  const b = brief(fixture("edge.csv"));
  assertEquals(b.format, "chrome");
  assertEquals(b.rows.length, 2);
});

Deno.test("Safari: a BOM, a two-line note; OTPAuth ignored", () => {
  assertEquals(brief(fixture("safari.csv")), {
    format: "safari",
    rows: [
      ["https://example.com", "ada@example.com", "Fixture-Pass-1", ""],
      ["https://mail.example.org", "ada", "Fixture-Pass-5", "two\nline note"],
    ],
    skipped: [],
  });
});

Deno.test("Firefox: HTTP authentication and internal entries skipped", () => {
  assertEquals(brief(fixture("firefox.csv")), {
    format: "firefox",
    rows: [["https://example.com", "ada@example.com", "Fixture-Pass-1", ""]],
    skipped: ["3 not-web", "4 not-web"],
  });
});

Deno.test("1Password 8: the first web address of several; a note without a site skipped", () => {
  assertEquals(brief(fixture("1password.csv")), {
    format: "1password",
    rows: [
      ["https://example.com", "ada@example.com", "Fixture-Pass-1", ""],
      ["https://forum.example.org", "ada", "Fixture-Pass-8", "Old forum"],
    ],
    skipped: ["4 no-url"],
  });
});

Deno.test("1Password 7: the website column", () => {
  assertEquals(brief(fixture("1password7.csv")).rows, [
    ["https://example.com", "ada@example.com", "Fixture-Pass-1", ""],
  ]);
});

Deno.test("Bitwarden: login items only, the first of several URIs", () => {
  assertEquals(brief(fixture("bitwarden.csv")), {
    format: "bitwarden",
    rows: [
      ["https://example.com", "ada@example.com", "Fixture-Pass-1", ""],
      ["https://git.example.org", "ada", "Fixture-Pass-9", "note"],
    ],
    skipped: ["4 not-login"],
  });
});

Deno.test("malformed rows: skipped with their line and reason, never their values", () => {
  const parsed = parseImport(fixture("malformed.csv"));
  assertEquals(parsed.rows.map((r) => r.origin), ["https://ok.example.com"]);
  assertEquals(parsed.skipped, [
    { line: 3, reason: "columns" },
    { line: 4, reason: "not-web" },
    { line: 5, reason: "no-url" },
    { line: 6, reason: "columns" },
  ]);
  const said = JSON.stringify(parsed.skipped);
  for (const n of [11, 12, 13]) assert(!said.includes(`Fixture-Pass-${n}`));
});

Deno.test("unknown, empty or broken files throw a message with no value in it", () => {
  for (
    const text of [
      "",
      "a,b,c\n1,2,3\n",
      'name,url,username,password\nx,https://x.example,u,"Fixture-Secret\n',
    ]
  ) {
    const err = assertThrows(() => parseImport(text), CsvImportError);
    assert(!err.message.includes("Fixture-Secret"));
  }
});

Deno.test("exportCsv: Chrome's format, quoted where needed, and it reads back", () => {
  const text = exportCsv([
    {
      origin: "https://example.com",
      username: "ada",
      password: 'p,"q"',
      note: "line1\nline2",
    },
    { origin: "http://192.168.1.1:8080", username: "", password: " spaced " },
  ]);
  assert(text.startsWith("name,url,username,password,note\r\n"));
  assertEquals(brief(text).rows, [
    ["https://example.com", "ada", 'p,"q"', "line1\nline2"],
    ["http://192.168.1.1:8080", "", " spaced ", ""],
  ]);
});
