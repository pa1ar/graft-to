import { afterEach, describe, expect, mock, test } from "bun:test";
import { isAllowedCraftUrl, proxyCraftRequest, loadNoteForSummary, extractAllMarkdown } from "@graft/api/craft";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

describe("isAllowedCraftUrl", () => {
  test("accepts Craft API links", () => {
    expect(isAllowedCraftUrl("https://connect.craft.do/links/abc/api/v1")).toBe(true);
    expect(isAllowedCraftUrl("https://craft.do/x")).toBe(true);
  });

  test("rejects other hosts, schemes and tricks", () => {
    for (const url of [
      "http://connect.craft.do/links/abc/api/v1",
      "https://evil.example/links/abc",
      "https://craft.do.evil.example/",
      "https://evilcraft.do/",
      "https://user:pw@connect.craft.do/",
      "https://connect.craft.do:8443/",
      "https://169.254.169.254/latest",
      "not a url",
    ]) {
      expect(isAllowedCraftUrl(url)).toBe(false);
    }
  });
});

const req = (headers: Record<string, string>, url = "https://1ar.io/api/graft/craft/documents?limit=5") =>
  new Request(url, { headers });

describe("proxyCraftRequest", () => {
  test("401 without credentials", async () => {
    const res = await proxyCraftRequest(req({}), "documents");
    expect(res.status).toBe(401);
  });

  test("400 for a non-Craft target and never fetches", async () => {
    const fetchMock = mock(async () => new Response("{}"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const res = await proxyCraftRequest(req({ "x-craft-url": "https://evil.example/api", "x-craft-key": "k" }), "documents");
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("forwards path, query and bearer key to Craft", async () => {
    let seen: { url: string; auth: string | null } | null = null;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen = { url: String(input), auth: new Headers(init?.headers).get("Authorization") };
      return Response.json({ items: [] }, { headers: { "x-ratelimit-remaining": "9" } });
    }) as typeof fetch;
    const res = await proxyCraftRequest(
      req({ "x-craft-url": "https://connect.craft.do/links/abc/api/v1/", "x-craft-key": "secret" }),
      "documents",
    );
    expect(res.status).toBe(200);
    expect(seen!).toEqual({ url: "https://connect.craft.do/links/abc/api/v1/documents?limit=5", auth: "Bearer secret" });
    expect(res.headers.get("x-ratelimit-remaining")).toBe("9");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});

describe("loadNoteForSummary", () => {
  const body = (b: unknown) =>
    new Request("https://1ar.io/api/graft/summarize", { method: "POST", body: JSON.stringify(b) });

  test("rejects tags and non-Craft URLs before fetching", async () => {
    const fetchMock = mock(async () => new Response("{}"));
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    const tag = await loadNoteForSummary(body({ nodeId: "1", nodeType: "tag", craftUrl: "https://connect.craft.do/x", craftKey: "k" }));
    expect(tag.ok).toBe(false);
    const evil = await loadNoteForSummary(body({ nodeId: "1", nodeType: "document", craftUrl: "https://evil.example", craftKey: "k" }));
    expect(evil.ok).toBe(false);
    if (!evil.ok) expect(evil.response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test("loads markdown from the block tree", async () => {
    globalThis.fetch = (async () =>
      Response.json({ markdown: "# Title", content: [{ markdown: "Some body text here" }] })) as unknown as typeof fetch;
    const note = await loadNoteForSummary(body({ nodeId: "a&b", nodeType: "document", craftUrl: "https://connect.craft.do/x", craftKey: "k" }));
    expect(note).toEqual({ ok: true, content: "# Title\n\nSome body text here" });
  });
});

test("extractAllMarkdown handles arrays and nesting", () => {
  expect(extractAllMarkdown([{ markdown: "a", content: [{ markdown: "b" }] }, { markdown: "c" }])).toBe("a\n\nb\n\nc");
});
