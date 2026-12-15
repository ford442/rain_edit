# State of the App — report template

Post one report per release-track issue as a comment on that issue, **before
closing it**. Generate the evidence with `scripts/capture-state.mjs` against the
**live** URL (never `localhost` for acceptance), then fill this in. Do not paste
tokens or other secrets.

```bash
CHROMIUM_PATH=/path/to/chromium   # only if the installed build differs from Playwright's
node scripts/capture-state.mjs "$URL" --expect-sha "$(git rev-parse HEAD)" --out .release-evidence/$(git rev-parse --short HEAD)
```

It writes `state.json` and `desktop-1440x900.png`, `short-1024x594.png`,
`mobile-390x844.png`, and exits non-zero on any console/network error, a SHA
mismatch, a missing `version.json`, or unsized rain canvases.

````markdown
## State of the App — <issue #> — <date>

**Deployed URL:** <https://…/>
**Commit under test (full SHA):** `<40 hex>`
**Live `version.json` SHA:** `<40 hex>`  (must equal the line above)
**Built at / version:** <builtAt> / <version>

### `npm run ci`
| Step | Result |
| --- | --- |
| check (syntax + lenses) | pass / fail |
| typecheck | pass / fail |
| test | <n>/<n> pass |
| build | pass / fail — warnings: <none / list> |
| check:secrets | pass (<n> files) |
| test:smoke | <n>/<n> pass |

Clean-checkout proof: `git clean -xdf && npm ci && npm run ci` at the SHA above.

### Build output summary
<paste the `vite build` asset table; compare with docs/release/build-baseline.md>

### Live console and network (from `state.json`)
| Viewport | Console errors | Network errors | WebGL2 | crossOriginIsolated |
| --- | ---: | ---: | --- | --- |
| 1440×900 | 0 | 0 | true | false |
| 1024×594 | 0 | 0 | true | false |
| 390×844 | 0 | 0 | true | false |

Any non-zero count: list each error with a justification.

### Screenshots of the live app
Desktop 1440×900 · short 1024×594 · mobile 390×844 (embed or link).

### Open items / known issues
<what is not done, not verified, or deliberately deferred>
````

## Where screenshots live

The REST API cannot attach images to comments. Either drag-and-drop them into
the comment in the GitHub web UI, or commit them to a dedicated orphan branch
(`release-evidence`, never merged into `main`) and embed
`https://raw.githubusercontent.com/ford442/rain_edit/release-evidence/<path>.png`.
`.release-evidence/` is gitignored so local captures never reach `main`.
