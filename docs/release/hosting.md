# Hosting, deploy and rotation

Status: **transport decided (storage manager), production host open.** The repo
cannot identify the production host, so the open items under *Decisions to
record* need the owner.

## Decisions to record (owner action)

| Decision | Status |
| --- | --- |
| Preview/staging host and URL | **Open.** Only known host: `https://test.1ink.us/rain-edit/` (Apache, sub-path; cited in bug reports #312–#325). It served a stale build (`index-CBBmnLmf.js`) and nothing in the repo deploys to it. Confirm it is the preview. |
| Production host and URL | **Open.** Not identifiable from the repo. |
| How preview and production paths differ | **Open.** The bundle is path-agnostic (`base: "./"`), so a sub-path or a root both work **as long as the URL ends in `/`** (below). |
| Deploy transport | **Decided (Dec 20): the storage manager** at `https://storage.noahcohn.com`, the same bundle endpoint this repo used before the release track (contract below). It pushes files to the web host over SFTP from the server. |
| Storage manager target folders | **Partly open.** Preview defaults to `rain-edit` (the folder the old script used). Production has no default: set `DEPLOY_PRODUCTION_FOLDER` once the owner confirms which folder (or host) the storage manager maps to production. |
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
export DEPLOY_TOKEN=...            # the storage manager's deploy token; never commit, never paste in issues
export DEPLOY_PREVIEW_URL=https://HOST/PATH/
# optional: DEPLOY_ENDPOINT (default https://storage.noahcohn.com),
#           DEPLOY_PREVIEW_FOLDER (default rain-edit)
npm ci && npm run build            # dist/version.json records the commit
python deploy.py --target preview --dry-run
python deploy.py --target preview
```

`deploy.py` reads credentials only from the process environment, checks them
before any network call, and refuses a dirty tree or a missing/dirty/stale
`dist/`. Production additionally needs `--yes`, `DEPLOY_PRODUCTION_URL` and
`DEPLOY_PRODUCTION_FOLDER`. After uploading it fetches `<url>/version.json` and
fails unless the live SHA equals the build's SHA. CI: `.github/workflows/preview.yml`
(manual; `preview` environment secret `DEPLOY_TOKEN`, variables
`DEPLOY_PREVIEW_URL` and optionally `DEPLOY_ENDPOINT`, `DEPLOY_PREVIEW_FOLDER`), which then runs `scripts/capture-state.mjs`
against the live URL.

### Storage manager contract (what `deploy.py` sends)

`POST $DEPLOY_ENDPOINT/api/deploy/rain-edit/bundle`

- `X-Deploy-Token: $DEPLOY_TOKEN`
- `multipart/form-data` with `target_folder` (the folder for this target) and
  `bundle` = `build.zip`, a zip of `dist/` (no `*.map`)
- Expected answer: `200` with JSON `{"uploaded": N, "failed": [{"path", "error"}]}`.
  Any `failed` entry fails the deploy.

This is the endpoint the pre-release `deploy.py` used (history up to
`07ed4b5`); its request shape is copied from that script and tested against a
local mock (`tests/deploy.test.js`), not yet against the live server.

**No rollback on the server.** The storage manager overwrites files in place and
keeps no previous release, and the swap is not atomic (old hashed assets stay
behind, which is harmless). `verify_live` still checks that `version.json`
serves the expected SHA after every upload.

To roll back, rebuild the earlier commit in a separate worktree and upload it
with the **current** `deploy.py`. Don't run the earlier commit's own
`deploy.py`: commits from before the storage manager switch carry a client that
posts to a `/releases/{target}` receiver that no host runs.

```bash
set -e                                   # stop at the first failing step
GOOD=$(git rev-parse --verify '<good-commit>^{commit}')
WT=../rain_edit-rollback                 # must not exist yet; remove a stale one first
git worktree add --detach "$WT" "$GOOD"
test "$(git -C "$WT" rev-parse HEAD)" = "$GOOD"   # the worktree is at the commit you asked for
(cd "$WT" && npm ci && npm run build)
python deploy.py --target preview --repo-root "$WT" --dry-run
python deploy.py --target preview --repo-root "$WT"
git worktree remove "$WT"
```

`set -e` matters: if `git worktree add` fails (for example because a worktree
from an earlier attempt is still there), the steps after it would otherwise
build and deploy whatever that old worktree holds.

Only commits from `07ed4b5` (the release track, #375) onward can be rolled back
to this way: older builds don't write `dist/version.json`, and `deploy.py`
refuses a build without it.

`--repo-root` makes the guards check the worktree's tree and `dist/` against
its own HEAD, so the SHA check passes for the commit being restored.

## Rotating the deploy token (owner action)

`AGENTS.md` records that a deploy token was once committed, and the repository
is public: treat it as compromised.

1. Issue a new token on the storage manager; store it only as the
   `DEPLOY_TOKEN` secret (CI `preview` environment) and in the maintainer's shell.
2. Revoke the old token on the storage manager. If other projects deploy
   through it with the same token, give them the new one at the same time.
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
