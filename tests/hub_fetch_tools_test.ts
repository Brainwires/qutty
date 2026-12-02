// The companion's background web tools (lib/hub/fetch-tools.ts) on a fake network, with no real
// request: web_fetch's extraction of a fixture page (lib/web/extract.ts) as markdown, text and
// html, a selector, the caps (characters, bytes, time), Qutty's user agent and no cookies;
// robots.txt (lib/web/robots.ts); and web_crawl's limits, robots.txt honoured or ignored, its
// rate and the site's Crawl-delay, include / exclude, and cancelling it.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import {
  CRAWL_LIMITS,
  fetchPage,
  type FetchToolHost,
  httpUrl,
  USER_AGENT,
  webCrawl,
  webFetch,
} from "../lib/hub/fetch-tools.ts";
import { HubError } from "../lib/hub/core.ts";
import { extractPage, parseHtml, selectAll } from "../lib/web/extract.ts";
import {
  ALLOW_ALL,
  DISALLOW_ALL,
  parseRobots,
  robotsAllow,
} from "../lib/web/robots.ts";

const ARTICLE = Deno.readTextFileSync(
  new URL("./fixtures/web-fetch/article.html", import.meta.url),
);
const PAGE_URL = "https://blog.example.com/posts/v2/index.html";

interface FakePage {
  status?: number;
  type?: string;
  body: string;
}

/** A fake network over `pages` (anything else is a 404), with a clock only `sleep` moves. */
function fakeWeb(
  pages: Record<string, FakePage>,
  opts: { robots?: boolean; onFetch?: (url: string, n: number) => void } = {},
) {
  const requests: { url: string; init: RequestInit }[] = [];
  const sleeps: number[] = [];
  let clock = 1_000_000;
  const host: FetchToolHost = {
    fetch: (url, init) => {
      requests.push({ url, init });
      opts.onFetch?.(url, requests.length);
      const p = pages[url];
      if (!p) {
        return Promise.resolve(
          new Response("not found", {
            status: 404,
            headers: { "content-type": "text/plain" },
          }),
        );
      }
      return Promise.resolve(
        new Response(p.body, {
          status: p.status ?? 200,
          headers: { "content-type": p.type ?? "text/html; charset=utf-8" },
        }),
      );
    },
    sleep: (ms) => {
      sleeps.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
    respectRobots: () => opts.robots ?? true,
  };
  const fetched = () =>
    requests.map((r) => r.url).filter((u) => !u.endsWith("/robots.txt"));
  return { host, requests, sleeps, fetched };
}

const html = (title: string, links: string[], text = `About ${title}.`) =>
  `<html><head><title>${title}</title></head><body><main><p>${text}</p>${
    links.map((l) => `<a href="${l}">${l}</a>`).join(" ")
  }</main></body></html>`;

// --- extraction ------------------------------------------------------------------------------------

Deno.test("extract: a page's main content as markdown, without navigation, scripts or footers", () => {
  const page = extractPage(ARTICLE, { url: PAGE_URL });
  assertEquals(page.title, "Release notes & changes — Example Blog");
  assertEquals(page.description, "What changed in version 2.");
  const md = page.content;
  assert(md.startsWith("# Version 2 is out\n\n"), md);
  assertStringIncludes(
    md,
    "By [Ada](https://blog.example.com/people/ada) · 2 December 2026",
  );
  assertStringIncludes(
    md,
    "Version 2 brings **faster builds**, a *new* plugin API and fewer bugs. Read the " +
      "[upgrade guide](https://blog.example.com/posts/docs/upgrade.html#start) first.",
  );
  assertStringIncludes(
    md,
    "## What changed\n\n- Builds are twice as fast\n- The `--watch` flag is gone\n- Plugins get a [stable API](https://plugins.example.org/api)",
  );
  assertStringIncludes(md, "1. Update the package.\n2. Run the migration.");
  assertStringIncludes(
    md,
    "```\nnpm install example@2\nnpx example migrate\n```",
  );
  assertStringIncludes(md, "> It just works.");
  assertStringIncludes(md, "| Build | Time |\n| v1 | 40s |\n| v2 | 20s |");
  assertStringIncludes(
    md,
    "[the team](mailto:team@example.com).  \nThanks for reading.",
  );
  for (
    const gone of [
      "tracking",
      "color: red",
      "cookies",
      "Accept",
      "Privacy",
      "Related",
      "About",
    ]
  ) {
    assert(!md.includes(gone), `${gone} is not content`);
  }
  // Links: resolved, without fragments, once each, no mailto.
  assert(
    page.links.includes("https://blog.example.com/posts/docs/upgrade.html"),
  );
  assert(page.links.includes("https://blog.example.com/about"));
  assert(!page.links.some((l) => l.startsWith("mailto:") || l.includes("#")));
});

Deno.test("extract: text, html and a selector", () => {
  const text = extractPage(ARTICLE, { url: PAGE_URL, format: "text" }).content;
  assert(text.startsWith("Version 2 is out\n\nBy Ada · 2 December 2026"), text);
  assertStringIncludes(
    text,
    "Version 2 brings faster builds, a new plugin API",
  );
  assert(!text.includes("](") && !text.includes("**"));
  const h = extractPage(ARTICLE, {
    url: PAGE_URL,
    format: "html",
    selector: "article ul",
  }).content;
  assert(h.startsWith("<ul>"), h);
  assertStringIncludes(h, "<code>--watch</code>");
  const items =
    extractPage(ARTICLE, { selector: "ol li", format: "text" }).content;
  assertEquals(items, "Update the package.\n\nRun the migration.");
  assertEquals(
    extractPage(ARTICLE, { selector: "p.byline", format: "text" }).content,
    "By Ada · 2 December 2026",
  );
  assertThrows(
    () => extractPage(ARTICLE, { selector: "div > p" }),
    Error,
    "not supported",
  );
  assertThrows(
    () => extractPage(ARTICLE, { selector: "#missing" }),
    Error,
    "nothing on the page",
  );
  const root = parseHtml(
    '<div id="a"><p class="x y">1</p><p class="y">2</p></div>',
  );
  assertEquals(selectAll(root, "#a .y").length, 2);
  assertEquals(selectAll(root, "p.x.y").length, 1);
  assertEquals(selectAll(root, "[class=y]").length, 1);
});

Deno.test("extract: a body without an article; entities; broken markup", () => {
  const page = extractPage(
    "<title>T</title><nav><a href='/x'>Menu</a></nav><p>One &lt;two&gt; &#x41;&#66; caf&eacute;<p>Three</div>",
    { url: "https://x.test/" },
  );
  assertEquals(page.content, "One <two> AB caf&eacute;\n\nThree");
  assertEquals(page.links, ["https://x.test/x"]);
});

// --- robots.txt ----------------------------------------------------------------------------------

Deno.test("robots.txt: our group or *, longest match, Allow wins ties, wildcards, Crawl-delay", () => {
  const text = [
    "User-agent: *",
    "Disallow: /private",
    "Crawl-delay: 2",
    "",
    "User-agent: googlebot",
    "User-agent: qutty",
    "Disallow: /no-",
    "Allow: /no-way-in/open",
    "Disallow: /*.pdf$",
    "Crawl-delay: 5",
  ].join("\n");
  const mine = parseRobots(text, "Qutty");
  assertEquals(mine.crawlDelay, 5);
  assert(robotsAllow(mine, "https://s.test/private/x"), "our group replaces *");
  assert(!robotsAllow(mine, "https://s.test/no-qutty"));
  assert(robotsAllow(mine, "https://s.test/no-way-in/open/1"));
  assert(!robotsAllow(mine, "https://s.test/doc/a.pdf"));
  assert(robotsAllow(mine, "https://s.test/doc/a.pdf?x=1"));
  const other = parseRobots(text, "OtherBot");
  assert(!robotsAllow(other, "https://s.test/private/x"));
  assertEquals(other.crawlDelay, 2);
  assert(
    robotsAllow(
      parseRobots("User-agent: *\nDisallow:\n", "Qutty"),
      "https://s.test/a",
    ),
  );
  assert(robotsAllow(ALLOW_ALL, "https://s.test/a"));
  assert(!robotsAllow(DISALLOW_ALL, "https://s.test/a"));
  assert(robotsAllow(DISALLOW_ALL, "https://s.test/robots.txt"));
});

// --- web_fetch -----------------------------------------------------------------------------------

Deno.test("web_fetch: markdown by default, as Qutty, without cookies; caps and refusals", async () => {
  const web = fakeWeb({
    [PAGE_URL]: { body: ARTICLE },
    "https://blog.example.com/logo.png": { type: "image/png", body: "\x89PNG" },
    "https://blog.example.com/notes.txt": {
      type: "text/plain",
      body: "plain notes",
    },
  });
  const r = await webFetch(web.host, { url: PAGE_URL });
  assertEquals(r.status, 200);
  assertEquals(r.format, "markdown");
  assertEquals(r.title, "Release notes & changes — Example Blog");
  assert(String(r.content).startsWith("# Version 2 is out"));
  assertEquals(r.truncated, undefined);
  const init = web.requests[0].init;
  assertEquals(init.credentials, "omit");
  assertEquals(
    (init.headers as Record<string, string>)["user-agent"],
    USER_AGENT,
  );
  assertStringIncludes(USER_AGENT, "Qutty");
  assert(!("cookie" in (init.headers as Record<string, string>)));

  const short = await webFetch(web.host, {
    url: PAGE_URL,
    maxChars: 500,
    format: "text",
  });
  assertEquals(String(short.content).length, 500);
  assertEquals(short.truncated, true);
  const part = await webFetch(web.host, {
    url: PAGE_URL,
    selector: "h2",
    format: "text",
  });
  assertEquals(part.content, "What changed\n\nUpgrading");
  const txt = await webFetch(web.host, {
    url: "https://blog.example.com/notes.txt",
  });
  assertEquals(txt.content, "plain notes");
  await assertRejects(
    () => webFetch(web.host, { url: "https://blog.example.com/logo.png" }),
    HubError,
    "not a text page",
  );
  await assertRejects(
    () => webFetch(web.host, { url: "file:///etc/passwd" }),
    HubError,
    "only http",
  );
  await assertRejects(
    () => webFetch(web.host, { url: PAGE_URL, maxChars: 10 }),
    HubError,
  );
  await assertRejects(
    () => webFetch(web.host, { url: PAGE_URL, format: "pdf" }),
    HubError,
  );
  assertEquals(httpUrl("example.com/a"), "https://example.com/a");
});

Deno.test("fetchPage: a body past the byte cap is cut; a slow page times out", async () => {
  const web = fakeWeb({
    "https://s.test/big": { type: "text/plain", body: "y".repeat(10_000) },
  });
  const big = await fetchPage(web.host, "https://s.test/big", {
    maxBytes: 1000,
  });
  assertEquals(big.bytes, 1000);
  assertEquals(big.body.length, 1000);
  assertEquals(big.cut, true);
  const slow: FetchToolHost = {
    ...web.host,
    pageTimeoutMs: 20,
    fetch: (_url, init) =>
      new Promise((_resolve, reject) =>
        init.signal!.addEventListener(
          "abort",
          () => reject(new Error("aborted")),
        )
      ),
  };
  await assertRejects(
    () => fetchPage(slow, "https://s.test/slow"),
    HubError,
    "took longer",
  );
  const ctl = new AbortController();
  const pending = fetchPage(slow, "https://s.test/slow", {
    signal: ctl.signal,
  });
  ctl.abort();
  await assertRejects(() => pending, HubError, "cancelled");
});

// --- web_crawl -----------------------------------------------------------------------------------

const O = "https://site.test";
function site(
  robots =
    "User-agent: *\nDisallow: /private\n\nUser-agent: Qutty\nDisallow: /no-qutty\n",
) {
  return {
    [`${O}/robots.txt`]: { type: "text/plain", body: robots },
    [`${O}/`]: {
      body: html("Home", [
        "/a",
        "/b",
        "/a#top",
        "/no-qutty",
        "/private/x",
        "https://other.test/z",
        "/logo.png",
      ]),
    },
    [`${O}/a`]: { body: html("A", ["/a/1", "/a/2", "/"]) },
    [`${O}/b`]: { body: html("B", []) },
    [`${O}/a/1`]: { body: html("A1", ["/a/1/deep"]) },
    [`${O}/a/2`]: { body: html("A2", []) },
    [`${O}/a/1/deep`]: { body: html("Deep", []) },
    [`${O}/no-qutty`]: { body: html("Hidden", []) },
    [`${O}/private/x`]: { body: html("Private", []) },
    [`${O}/logo.png`]: { type: "image/png", body: "png" },
  } as Record<string, FakePage>;
}

Deno.test("web_crawl: breadth first, same origin, depth, robots.txt for Qutty, the rate", async () => {
  const web = fakeWeb(site());
  const r = await webCrawl(web.host, { url: `${O}/` });
  assertEquals(r.robots, "respected");
  assertEquals(r.stopped, "done");
  const pages = r.pages as {
    url: string;
    depth: number;
    title?: string;
    text?: string;
    error?: string;
  }[];
  assertEquals(pages.map((p) => p.url), [
    `${O}/`,
    `${O}/a`,
    `${O}/b`,
    `${O}/private/x`, // only * disallows it: Qutty's own group replaces *
    `${O}/logo.png`,
    `${O}/a/1`,
    `${O}/a/2`,
  ]);
  assertEquals(pages.map((p) => p.depth), [0, 1, 1, 1, 1, 2, 2]);
  assertEquals(pages[1].title, "A");
  assertStringIncludes(pages[1].text ?? "", "About A.");
  assertStringIncludes(pages[4].error ?? "", "not a text page");
  assertEquals(r.skipped, { robots: 1, filtered: 0, offOrigin: 1 });
  // robots.txt was read once; the disallowed page and the other origin never fetched.
  assertEquals(
    web.requests.filter((q) => q.url.endsWith("/robots.txt")).length,
    1,
  );
  assert(!web.fetched().includes(`${O}/no-qutty`));
  assert(!web.fetched().some((u) => u.startsWith("https://other.test")));
  assert(!web.fetched().includes(`${O}/a/1/deep`), "past maxDepth");
  // One request a second: a 1000 ms wait before every page but the first.
  assertEquals(web.sleeps, Array(6).fill(1000));
});

Deno.test("web_crawl: maxPages, include / exclude, rate, and the hard caps", async () => {
  const web = fakeWeb(site());
  const two = await webCrawl(web.host, { url: `${O}/`, maxPages: 2 });
  assertEquals(two.crawled, 2);
  assertEquals(two.stopped, "maxPages");
  const only = await webCrawl(fakeWeb(site()).host, {
    url: `${O}/`,
    include: "/a",
    exclude: "/a/2",
  });
  assertEquals((only.pages as { url: string }[]).map((p) => p.url), [
    `${O}/`,
    `${O}/a`,
    `${O}/a/1`,
  ]);
  const fast = fakeWeb(site());
  await webCrawl(fast.host, { url: `${O}/`, rate: 4, maxPages: 3 });
  assertEquals(fast.sleeps, [250, 250]);
  const h = fakeWeb(site()).host;
  await assertRejects(
    () => webCrawl(h, { url: `${O}/`, maxPages: CRAWL_LIMITS.maxPages + 1 }),
    HubError,
  );
  await assertRejects(
    () => webCrawl(h, { url: `${O}/`, maxDepth: 9 }),
    HubError,
  );
  await assertRejects(() => webCrawl(h, { url: `${O}/`, rate: 50 }), HubError);
  await assertRejects(
    () => webCrawl(h, { url: `${O}/`, include: "(" }),
    HubError,
    "regular expression",
  );
  const cut = await webCrawl(fakeWeb(site()).host, {
    url: `${O}/`,
    perPageChars: 3,
    maxPages: 1,
  });
  assertEquals(
    (cut.pages as { text: string; truncated: boolean }[])[0].text,
    "Abo",
  );
});

Deno.test("web_crawl: robots.txt ignored when Settings says so; unreadable robots.txt allows nothing", async () => {
  const web = fakeWeb(site(), { robots: false });
  const r = await webCrawl(web.host, { url: `${O}/`, maxDepth: 1 });
  assertEquals(r.robots, "ignored");
  assert(web.fetched().includes(`${O}/no-qutty`));
  assertEquals(
    web.requests.filter((q) => q.url.endsWith("/robots.txt")).length,
    0,
  );
  const broken = site();
  broken[`${O}/robots.txt`] = { status: 503, type: "text/plain", body: "down" };
  const r2 = await webCrawl(fakeWeb(broken).host, { url: `${O}/` });
  assertEquals(r2.crawled, 0);
  assertEquals((r2.skipped as { robots: number }).robots, 1);
  // A missing robots.txt (404) allows everything.
  const none = site();
  delete none[`${O}/robots.txt`];
  const r3 = await webCrawl(fakeWeb(none).host, { url: `${O}/`, maxDepth: 1 });
  assert(
    (r3.pages as { url: string }[]).some((p) => p.url === `${O}/no-qutty`),
  );
});

Deno.test("web_crawl: the site's Crawl-delay when it is longer than the rate (capped)", async () => {
  const web = fakeWeb(site("User-agent: *\nCrawl-delay: 3\n"));
  await webCrawl(web.host, { url: `${O}/`, maxPages: 3 });
  assertEquals(web.sleeps, [3000, 3000]);
  const slow = fakeWeb(site("User-agent: *\nCrawl-delay: 9999\n"));
  await webCrawl(slow.host, { url: `${O}/`, maxPages: 2 });
  assertEquals(slow.sleeps, [CRAWL_LIMITS.maxCrawlDelayS * 1000]);
});

Deno.test("web_crawl: cancelled mid-crawl, it stops and returns what it read", async () => {
  const ctl = new AbortController();
  const web = fakeWeb(site(), {
    onFetch: (url) => {
      if (url === `${O}/b`) ctl.abort();
    },
  });
  const r = await webCrawl(web.host, { url: `${O}/` }, ctl.signal);
  assertEquals(r.stopped, "cancelled");
  assertEquals((r.pages as { url: string }[]).map((p) => p.url), [
    `${O}/`,
    `${O}/a`,
  ]);
  assertEquals(web.fetched().at(-1), `${O}/b`);
});
