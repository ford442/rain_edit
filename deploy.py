#!/usr/bin/env python3
"""Deploy dist/ to the preview or production host.

    python deploy.py --target preview [--dry-run]
    python deploy.py --target production --yes

Credentials and host settings come ONLY from the process environment (this
script never reads .env files or accepts a token on the command line):

    DEPLOY_TOKEN         required for a real deploy; checked before any network call
    DEPLOY_ENDPOINT      base URL of the release receiver (see docs/release/hosting.md)
    DEPLOY_PREVIEW_URL   public URL of the preview site     (target=preview)
    DEPLOY_PRODUCTION_URL public URL of the production site (target=production)

Guards (all must pass, for --dry-run too, so a rehearsal shows the real verdict):
  * the git working tree is clean (tracked files);
  * dist/version.json exists, is not marked dirty, and its sha equals HEAD, so a
    stale or hand-edited dist/ is refused (rebuild with `npm run build`).

Source maps (*.map) are never uploaded. The receiver must keep the previous
release(s) available for rollback; --keep tells it how many to retain.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
TARGET_URL_ENV = {"preview": "DEPLOY_PREVIEW_URL", "production": "DEPLOY_PRODUCTION_URL"}


class DeployError(Exception):
    """A refusal with a message that is safe to print (never contains secrets)."""


def git(root: Path, *args: str) -> str:
    try:
        out = subprocess.run(
            ["git", *args], cwd=root, check=True, capture_output=True, text=True
        )
    except (OSError, subprocess.CalledProcessError) as exc:
        raise DeployError(f"git {' '.join(args)} failed: {exc}") from exc
    return out.stdout.strip()


def check_tree(root: Path) -> str:
    """Return HEAD's sha, refusing a dirty tree."""
    if git(root, "status", "--porcelain", "--untracked-files=no"):
        raise DeployError("working tree has uncommitted changes; commit or stash them first")
    return git(root, "rev-parse", "HEAD")


def check_dist(dist: Path, head: str) -> dict:
    """Return dist/version.json, refusing a missing, dirty or stale build."""
    version_file = dist / "version.json"
    if not version_file.is_file():
        raise DeployError(f"{version_file} is missing; run `npm run build` first")
    version = json.loads(version_file.read_text())
    if version.get("dirty"):
        raise DeployError("dist/ was built from a dirty tree; rebuild from a clean checkout")
    if version.get("sha") != head:
        raise DeployError(
            f"dist/ is stale: built from {str(version.get('sha'))[:7]}, HEAD is {head[:7]}; "
            "run `npm run build`"
        )
    if not (dist / "index.html").is_file():
        raise DeployError(f"{dist / 'index.html'} is missing")
    return version


def package(dist: Path) -> tuple[bytes, list[str]]:
    """Deterministic tar.gz of dist/ without source maps. Returns (bytes, names)."""
    names = sorted(
        str(p.relative_to(dist))
        for p in dist.rglob("*")
        if p.is_file() and p.suffix != ".map"
    )
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz", compresslevel=9) as tar:
        for name in names:
            info = tarfile.TarInfo(name)
            data = (dist / name).read_bytes()
            info.size, info.mtime, info.mode = len(data), 0, 0o644
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue(), names


def upload(endpoint: str, token: str, target: str, version: dict, body: bytes, keep: int) -> None:
    request = urllib.request.Request(
        f"{endpoint.rstrip('/')}/releases/{target}",
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/gzip",
            "X-Release-Sha": version["sha"],
            "X-Release-Sha256": hashlib.sha256(body).hexdigest(),
            "X-Keep-Releases": str(keep),
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=300) as resp:
            if not 200 <= resp.status < 300:
                raise DeployError(f"receiver answered HTTP {resp.status}")
    except urllib.error.HTTPError as exc:
        raise DeployError(f"receiver rejected the release: HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise DeployError(f"could not reach the receiver: {exc.reason}") from exc


def verify_live(public_url: str, sha: str, attempts: int = 5) -> None:
    url = f"{public_url.rstrip('/')}/version.json"
    live = None
    for attempt in range(attempts):
        try:
            req = urllib.request.Request(url, headers={"Cache-Control": "no-cache"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                live = json.load(resp).get("sha")
        except (urllib.error.URLError, ValueError) as exc:
            live = f"unreachable ({exc})"
        if live == sha:
            return
        time.sleep(min(2**attempt, 8))
    raise DeployError(f"{url} serves {live}, expected {sha}")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--target", choices=sorted(TARGET_URL_ENV), required=True)
    parser.add_argument("--dry-run", action="store_true", help="run every check, upload nothing")
    parser.add_argument("--yes", action="store_true", help="confirm a production deploy")
    parser.add_argument("--keep", type=int, default=3, help="releases the host retains (>= 2)")
    parser.add_argument("--dist", default="dist")
    parser.add_argument("--repo-root", default=str(ROOT), help=argparse.SUPPRESS)
    args = parser.parse_args(argv)

    try:
        if args.keep < 2:
            raise DeployError("--keep must be at least 2 so the previous release stays available")
        env = os.environ
        token = env.get("DEPLOY_TOKEN", "")
        endpoint = env.get("DEPLOY_ENDPOINT", "")
        public_url = env.get(TARGET_URL_ENV[args.target], "")

        # 1. Credentials/config first: nothing below touches the network without them.
        if not args.dry_run:
            missing = [
                name
                for name, value in (
                    ("DEPLOY_TOKEN", token),
                    ("DEPLOY_ENDPOINT", endpoint),
                    (TARGET_URL_ENV[args.target], public_url),
                )
                if not value
            ]
            if missing:
                raise DeployError(f"missing environment variable(s): {', '.join(missing)}")
            if args.target == "production" and not args.yes:
                raise DeployError("production deploys need --yes")

        # 2. Tree and build guards.
        root = Path(args.repo_root)
        head = check_tree(root)
        dist = Path(args.dist)
        dist = dist if dist.is_absolute() else root / dist
        version = check_dist(dist, head)
        body, names = package(dist)

        print(f"target:  {args.target}")
        print(f"sha:     {version['sha']}")
        print(f"built:   {version.get('builtAt')}  (version {version.get('version')})")
        print(f"package: {len(names)} files, {len(body) / 1e6:.1f} MB gz (source maps excluded)")
        print(f"token:   {'set' if token else 'not set (not needed for --dry-run)'}")

        if args.dry_run:
            print("dry run: all checks passed, nothing uploaded")
            return 0

        upload(endpoint, token, args.target, version, body, args.keep)
        verify_live(public_url, version["sha"])
        print(f"deployed: {public_url}\nlive sha: {version['sha']}")
        return 0
    except DeployError as exc:
        print(f"deploy refused: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
