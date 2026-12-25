import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { after, before, describe, it } from "node:test";
import { resolveRequest, startServer } from "../playground/server.ts";

/** The playground's static server, against a fixture folder (tests/fixtures/site). */
const ROOT = fileURLToPath(new URL("./fixtures/site/", import.meta.url));
const PORT = 47388; // inside this project's port range, 47380-47389

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

function get(path: string, options: { host?: string; method?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: PORT, path, method: options.method ?? "GET", headers: { Host: options.host ?? `127.0.0.1:${PORT}` } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

describe("playground server", () => {
  let server: ReturnType<typeof startServer>;
  before(async () => {
    server = startServer(ROOT, PORT);
    await new Promise<void>((resolve) => server.on("listening", () => resolve()));
  });
  after(() => {
    server.close();
  });

  it("listens on 127.0.0.1 only", () => {
    assert.equal((server.address() as AddressInfo).address, "127.0.0.1");
  });

  it("serves the playground with a strict Content-Security-Policy and nosniff", async () => {
    const r = await get("/playground/");
    assert.equal(r.status, 200);
    assert.match(String(r.headers["content-type"]), /^text\/html/);
    assert.match(String(r.headers["content-security-policy"]), /default-src 'none'; script-src 'self'/);
    assert.equal(r.headers["x-content-type-options"], "nosniff");
    assert.match(r.body, /fixture page/);
  });

  it("redirects / to /playground/", async () => {
    const r = await get("/");
    assert.equal(r.status, 302);
    assert.equal(r.headers.location, "/playground/");
  });

  it("refuses a Host header that does not name this server (DNS rebinding)", async () => {
    assert.equal((await get("/playground/", { host: "evil.example" })).status, 421);
    assert.equal((await get("/playground/", { host: `attacker.test:${PORT}` })).status, 421);
    assert.equal((await get("/playground/", { host: `localhost:${PORT}` })).status, 200);
  });

  it("answers only GET and HEAD", async () => {
    assert.equal((await get("/playground/", { method: "POST" })).status, 405);
    assert.equal((await get("/playground/", { method: "PUT" })).status, 405);
    const head = await get("/playground/", { method: "HEAD" });
    assert.deepEqual([head.status, head.body], [200, ""]);
  });

  it("never serves a file outside its folder, however the path is spelled", async () => {
    for (const p of ["/../secret.txt", "/%2e%2e/secret.txt", "/playground/..%2f..%2fsecret.txt", "/..%5csecret.txt", "/playground/%2e%2e%5c%2e%2e%5csecret.txt", "/%252e%252e/secret.txt"]) {
      const r = await get(p);
      assert.equal(r.status, 404, p);
      assert.doesNotMatch(r.body, /not public/, p);
    }
  });

  it("does not serve dotfiles, encoded NULs or drive letters", async () => {
    for (const p of ["/.hidden", "/playground/index.html%00.txt", "/C:/Windows/win.ini", "/%E0%A4%A"]) {
      assert.equal((await get(p)).status, 404, p);
    }
  });

  it("resolveRequest maps paths inside the root and rejects the rest", () => {
    assert.ok(resolveRequest(ROOT, "/playground/index.html")?.endsWith("index.html"));
    assert.ok(resolveRequest(ROOT, "/playground/")?.endsWith("index.html"));
    assert.equal(resolveRequest(ROOT, "/playground"), null); // a folder is not a file
    assert.equal(resolveRequest(ROOT, "/../secret.txt"), null);
    assert.equal(resolveRequest(ROOT, "/playground/missing.js"), null);
  });
});
