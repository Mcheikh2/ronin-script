/**
 * A small static file server for the playground. It serves the built files in dist/ to this machine
 * only: it binds 127.0.0.1, answers only GET and HEAD, accepts only a Host header naming this server
 * (so a web page elsewhere cannot reach it through DNS rebinding), never leaves its root folder, and
 * sends a strict Content-Security-Policy.
 *
 *   npm start                        build, then serve on http://127.0.0.1:47380
 *   node playground/server.ts --port 47381
 */
import { createReadStream, existsSync, realpathSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, relative, resolve, sep } from "node:path";
import { pipeline } from "node:stream";
import { fileURLToPath } from "node:url";

const DEFAULT_PORT = 47380;

const TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".woff2": "font/woff2",
  ".ronin": "text/plain; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/plain; charset=utf-8",
  ".png": "image/png",
};

const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join("; ");

/** The folder to serve: dist/ next to the sources, or the parent folder when this file runs from a build. */
function defaultRoot(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  return import.meta.url.endsWith(".ts") ? resolve(here, "..", "dist") : resolve(here, "..");
}

function parsePort(argv: readonly string[]): number {
  const i = argv.indexOf("--port");
  const raw = i >= 0 ? argv[i + 1] : process.env.PORT;
  if (raw === undefined) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new RangeError(`--port must be a whole number from 1024 to 65535, got ${raw}`);
  return port;
}

function send(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "Cache-Control": "no-store" });
  res.end(text);
}

/** Map a URL path to a file inside `root`, or null if it is not a file there. Never leaves `root`. */
export function resolveRequest(root: string, rawPath: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  // Control characters, backslashes and drive letters have no business in a URL path here.
  if (/[\u0000-\u001f\\:]/.test(path)) return null;
  if (path.endsWith("/")) path += "index.html";
  const segments = path.split("/").filter((s) => s.length > 0);
  if (segments.some((s) => s === ".." || s.startsWith("."))) return null;
  const full = resolve(root, ...segments);
  const rel = relative(root, full);
  if (rel.startsWith("..") || rel.includes(`..${sep}`) || resolve(root, rel) !== full) return null;
  if (!existsSync(full)) return null;
  // A link inside the root must not point outside it.
  const real = realpathSync(full);
  const realRoot = realpathSync(root);
  if (real !== realRoot && !real.startsWith(realRoot + sep)) return null;
  return statSync(real).isFile() ? real : null;
}

export function startServer(root: string, port: number): ReturnType<typeof createServer> {
  const allowedHosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.setHeader("Allow", "GET, HEAD");
      send(res, 405, "method not allowed");
      return;
    }
    if (!allowedHosts.has(req.headers.host ?? "")) {
      send(res, 421, "this server answers only to 127.0.0.1 and localhost");
      return;
    }
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    if (url.pathname === "/" || url.pathname === "/playground") {
      res.writeHead(302, { Location: "/playground/", "Content-Security-Policy": CSP });
      res.end();
      return;
    }
    const file = resolveRequest(root, url.pathname);
    if (file === null) {
      send(res, 404, "not found");
      return;
    }
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "Content-Security-Policy": CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Opener-Policy": "same-origin",
      "Cross-Origin-Resource-Policy": "same-origin",
      "Cache-Control": "no-cache",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    // A file can still fail to open or read after the checks above (removed or locked by another process,
    // as a rebuild of dist/ can do on Windows): the headers are sent, so the reply can only be cut short. An
    // unhandled stream error would end the server (found by the 2026-12-25 review).
    pipeline(createReadStream(file), res, (err) => {
      if (err) res.destroy();
    });
  });
  server.listen(port, "127.0.0.1");
  return server;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = defaultRoot();
  if (!existsSync(join(root, "playground", "index.html"))) {
    console.error(`No build found in ${root}. Run \`npm run build\` first (or \`npm start\`, which builds and serves).`);
    process.exit(1);
  }
  const port = parsePort(process.argv.slice(2));
  const server = startServer(root, port);
  server.on("listening", () => console.log(`Ronin Script playground: http://127.0.0.1:${port}/playground/  (serving ${root}; Ctrl+C stops it)`));
  server.on("error", (e) => {
    console.error(`could not listen on 127.0.0.1:${port}: ${e.message}`);
    process.exit(1);
  });
}
