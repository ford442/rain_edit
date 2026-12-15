// Minimal static server for dist/ used to rehearse a deploy locally.
//   node scripts/serve-dist.mjs [--dir dist] [--port 4310] [--mount /rain-edit]
// `--mount` serves the app from a sub-path. Like Apache/nginx for a directory,
// `/rain-edit` answers 301 -> `/rain-edit/`: the bundle uses `base: "./"`, so
// index.html must be loaded from a URL ending in "/" for its ./assets links to
// resolve. Unknown paths are a real 404 (never a 302 to HTML).
// This is a test helper, not the production host (see docs/release/hosting.md).
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".opus": "audio/ogg; codecs=opus",
  ".map": "application/json",
};

export function startServer({ dir = "dist", port = 4310, mount = "" } = {}) {
  const root = resolve(dir);
  const prefix = mount.replace(/\/+$/, "");
  const server = createServer((req, res) => {
    let path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    if (prefix) {
      if (path === prefix) {
        res.writeHead(301, { Location: `${prefix}/` });
        return res.end();
      }
      if (path !== prefix && !path.startsWith(`${prefix}/`)) return notFound(res);
      path = path.slice(prefix.length) || "/";
    }
    if (path.endsWith("/")) path += "index.html";
    const file = normalize(join(root, path));
    if (file !== root && !file.startsWith(root + sep)) return notFound(res);
    if (!existsSync(file) || !statSync(file).isFile()) return notFound(res);
    const html = extname(file) === ".html" || file.endsWith("version.json");
    res.writeHead(200, {
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Cache-Control": html ? "no-cache" : "public, max-age=31536000, immutable",
    });
    createReadStream(file).pipe(res);
  });
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)));
}

function notFound(res) {
  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("not found");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { values } = parseArgs({
    options: { dir: { type: "string" }, port: { type: "string" }, mount: { type: "string" } },
  });
  const server = await startServer({
    dir: values.dir,
    port: values.port ? Number(values.port) : undefined,
    mount: values.mount,
  });
  const { port } = server.address();
  console.log(`serving ${values.dir ?? "dist"} at http://127.0.0.1:${port}${values.mount ?? ""}/`);
}
