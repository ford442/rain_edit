# Hosting, deploy and rotation

Status: **mechanism implemented, host decisions open.** The repo cannot identify
the production host, so the items under *Decisions to record* need the owner.

## Decisions to record (owner action)

| Decision | Status |
| --- | --- |
| Preview/staging host and URL | **Open.** Only known host: `https://test.1ink.us/rain-edit/` (Apache, sub-path; cited in bug reports #312–#325). It served a stale build (`index-CBBmnLmf.js`) and nothing in the repo deploys to it. Confirm it is the preview. |
| Production host and URL | **Open.** Not identifiable from the repo. |
| How preview and production paths differ | **Open.** The bundle is path-agnostic (`base: "./"`), so a sub-path or a root both work **as long as the URL ends in `/`** (below). |
| Deploy transport | **Open.** `deploy.py` speaks the HTTP receiver contract below; the real host must either implement it or `upload()` in `deploy.py` must be swapped for the host's actual mechanism (rsync/SFTP/…). |
| Deploy token rotation | **Open — do this before any deploy.** See below. |

## URL shape

`index.html` references `./assets/...`, so it must be loaded from a URL ending
in `/` (`/rain-edit/`, not `/rain-edit`). Directory-style redirects (Apache's
`DirectorySlash`, nginx, `scripts/serve-dist.mjs --mount`) do this
automatically; without one, `/rain-edit` loads a blank page because `./assets/`
resolves to `/assets/`. Textures and other `public/` files are resolved relative
to the *module* (`src/runtime/publicAsset.js`), so they load wherever the
bundle is mounted. Verified locally with `node scripts/serve-dist.mjs --mount
/rain-edit` for both `/rain-edit` (via the 301) and `/rain-edit/`.

## Required response headers

| Path | Requirement |
| --- | --- |
| `assets/rain_sim-*.wasm` | `Content-Type: application/wasm` |
| `assets/*.js` (incl. module workers) | a JavaScript MIME type (`text/javascript`); workers are ES modules |
| `assets/*` (content-hashed) | `Cache-Control: public, max-age=31536000, immutable` |
| `index.html`, `version.json` | revalidated on every load: `Cache-Control: no-cache` (not `max-age=600`) |
| text, wasm, ttf | gzip or brotli (`js css html json svg wasm ttf`) |
| unknown paths | real `404` (not a `302` to an HTML page) |
| `assets/` | no directory listing |
| all | **no** `Cross-Origin-Opener-Policy` / `Cross-Origin-Embedder-Policy` — the app does not use `SharedArrayBuffer`, and COEP `require-corp` can block the Google Fonts stylesheet (no `crossorigin` attribute) |
| `*.map` | not served (`deploy.py` never uploads them) |

Sample Apache `.htaccess` for the app directory (**unverified** on the real host;
confirm with the checks below):

```apache
Options -Indexes
AddType application/wasm .wasm
AddType text/javascript .js .mjs
AddOutputFilterByType DEFLATE text/html text/css text/javascript application/json image/svg+xml application/wasm font/ttf
Header unset Cross-Origin-Opener-Policy
Header unset Cross-Origin-Embedder-Policy
<FilesMatch "^(index\.html|version\.json)$">
  Header set Cache-Control "no-cache"
</FilesMatch>
<FilesMatch "\.(js|css|wasm|ttf|png|jpg|svg|opus)$">
  Header set Cache-Control "public, max-age=31536000, immutable"
</FilesMatch>
ErrorDocument 404 "Not found"
```

(Un-hashed files under `img/` and `audio/` are also matched by the second rule;
tighten it to `assets/` if those are ever replaced in place.)

### Verify with curl

```bash
U=https://HOST/PATH/            # preview URL, trailing slash
curl -sI  "${U}version.json"   | grep -iE '^(HTTP|content-type|cache-control)'
curl -sI  "${U}"               | grep -iE '^(HTTP|content-type|cache-control|cross-origin)'
W=$(curl -s "${U}" | grep -o 'assets/rain_sim-[^"]*\.wasm' | head -1)   # or take the name from dist/
curl -sI -H 'Accept-Encoding: br, gzip' "${U}${W}" | grep -iE '^(HTTP|content-type|content-encoding|cache-control)'
curl -sI  "${U}assets/does-not-exist.js" | head -1        # expect 404
curl -sI  "${U}assets/"                  | head -1        # expect 403/404, not a listing
```

## Deploying

```bash
export DEPLOY_TOKEN=...            # from the secret manager; never commit, never paste in issues
export DEPLOY_ENDPOINT=https://RECEIVER
export DEPLOY_PREVIEW_URL=https://HOST/PATH/
npm ci && npm run build            # dist/version.json records the commit
python deploy.py --target preview --dry-run
python deploy.py --target preview
```

`deploy.py` reads credentials only from the process environment, checks them
before any network call, and refuses a dirty tree, a missing/dirty/stale
`dist/`, or `--keep < 2`. Production additionally needs `--yes` and
`DEPLOY_PRODUCTION_URL`. After uploading it fetches `<url>/version.json` and
fails unless the live SHA equals the build's SHA. CI: `.github/workflows/preview.yml`
(manual; `preview` environment secrets `DEPLOY_TOKEN`, `DEPLOY_ENDPOINT`,
variable `DEPLOY_PREVIEW_URL`), which then runs `scripts/capture-state.mjs`
against the live URL.

### Receiver contract (what `deploy.py` sends)

`POST $DEPLOY_ENDPOINT/releases/{preview|production}`

- `Authorization: Bearer $DEPLOY_TOKEN`
- `Content-Type: application/gzip`; body = tar.gz of `dist/` (no `*.map`)
- `X-Release-Sha` (full commit), `X-Release-Sha256` (body digest), `X-Keep-Releases` (≥ 2)
- 2xx on success. The receiver must unpack into a new release directory, switch
  the live pointer atomically, and **keep the previous release(s)** so rollback
  (release-candidate issue) is a pointer flip.

This contract is `deploy.py`'s own design, tested only against a local mock
(`tests/deploy.test.js`). It has **not** been confirmed against any real host.

## Rotating the deploy token (owner action)

`AGENTS.md` records that a deploy token was once committed, and the repository
is public: treat it as compromised.

1. Issue a new token in the secret manager / on the receiver; store it only as
   the `DEPLOY_TOKEN` secret (CI) and in the maintainer's shell.
2. Revoke the old token on the receiver.
3. Prove it: a request with the old token must be rejected (record the status
   code only — never the token).
4. Decide on a history rewrite (`git filter-repo` / BFG) to purge it from public
   history. A rewrite invalidates every clone and open PR, so it is a separate
   decision; rotation makes it hygiene rather than an emergency.

## Backend CORS

`src/StorageAPI.js` calls `https://storage.noahcohn.com` unless
`VITE_STORAGE_BASE_URL` is set at build time (`.env.example`). That backend must
send `Access-Control-Allow-Origin` for the preview and production origins, or
File Cabinet and VPS Files fail from those origins. Preview builds should point
at the same production backend unless a staging backend is stood up. Verify with:

```bash
curl -sI -H 'Origin: https://PREVIEW_ORIGIN' https://storage.noahcohn.com/ | grep -i access-control
```
