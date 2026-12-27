#!/usr/bin/env python3
"""Deploy dist/ to the preview or production host through the storage manager.

    python deploy.py --target preview [--dry-run]
    python deploy.py --target production --yes

The build is zipped and POSTed to the storage manager's bundle endpoint
(`/api/deploy/<project>/bundle`), which unpacks it and pushes the files to the
web host over SFTP; the SFTP credentials never leave the server.

Credentials and host settings come ONLY from the process environment (this
script never reads .env files or accepts a token on the command line):

    DEPLOY_TOKEN             required for a real deploy; checked before any network call
    DEPLOY_ENDPOINT          storage manager base URL (default https://storage.noahcohn.com)
    DEPLOY_PREVIEW_URL       public URL of the preview site     (target=preview)
    DEPLOY_PRODUCTION_URL    public URL of the production site (target=production)
    DEPLOY_PREVIEW_FOLDER    storage manager target folder for preview (default rain-edit)
    DEPLOY_PRODUCTION_FOLDER storage manager target folder for production (required)

Guards (all must pass, for --dry-run too, so a rehearsal shows the real verdict):
  * the git working tree is clean (tracked files);
  * dist/version.json exists, is not marked dirty, and its sha equals HEAD, so a
    stale or hand-edited dist/ is refused (rebuild with `npm run build`).

Source maps (*.map) are never uploaded. The storage manager overwrites files in
place and keeps no previous release. To roll back, build the earlier commit in a
separate worktree and run THIS deploy.py with --repo-root pointing at it; an
older commit's own deploy.py may speak a different upload contract
(see docs/release/hosting.md).
"""

from __future__ import annotations

import argparse
import io
import json
import os
import subprocess
import sys
import time
import uuid
import urllib.error
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PROJECT_NAME = "rain-edit"
DEFAULT_ENDPOINT = "https://storage.noahcohn.com"
TOKEN_HEADER = "X-Deploy-Token"
TARGET_URL_ENV = {"preview": "DEPLOY_PREVIEW_URL", "production": "DEPLOY_PRODUCTION_URL"}
TARGET_FOLDER_ENV = {"preview": "DEPLOY_PREVIEW_FOLDER", "production": "DEPLOY_PRODUCTION_FOLDER"}
DEFAULT_FOLDER = {"preview": PROJECT_NAME, "production": ""}  # production has no default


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
    """Deterministic zip of dist/ without source maps. Returns (bytes, names)."""
    names = sorted(
        p.relative_to(dist).as_posix()
        for p in dist.rglob("*")
        if p.is_file() and p.suffix != ".map"
    )
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for name in names:
            info = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            archive.writestr(info, (dist / name).read_bytes())
    return buf.getvalue(), names


def multipart(fields: dict[str, str], file_field: str, filename: str, data: bytes) -> tuple[bytes, str]:
    """Encode a multipart/form-data body (stdlib only). Returns (body, content type)."""
    boundary = f"----rain-edit-{uuid.uuid4().hex}"
    out = io.BytesIO()
    for key, value in fields.items():
        out.write(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{key}\"\r\n\r\n".encode())
        out.write(value.encode() + b"\r\n")
    out.write(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"{file_field}\"; "
        f"filename=\"{filename}\"\r\nContent-Type: application/zip\r\n\r\n".encode()
    )
    out.write(data + b"\r\n")
    out.write(f"--{boundary}--\r\n".encode())
    return out.getvalue(), f"multipart/form-data; boundary={boundary}"


def upload(endpoint: str, token: str, folder: str, body: bytes) -> int:
    """POST the zip to the storage manager's bundle endpoint. Returns files uploaded."""
    form, content_type = multipart({"target_folder": folder}, "bundle", "build.zip", body)
    request = urllib.request.Request(
        f"{endpoint.rstrip('/')}/api/deploy/{PROJECT_NAME}/bundle",
        data=form,
        method="POST",
        headers={TOKEN_HEADER: token, "Content-Type": content_type},
    )
    try:
        with urllib.request.urlopen(request, timeout=300) as resp:
            raw = resp.read()
    except urllib.error.HTTPError as exc:
        raise DeployError(f"storage manager rejected the bundle: HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise DeployError(f"could not reach the storage manager: {exc.reason}") from exc
    try:
        result = json.loads(raw)
    except ValueError as exc:
        raise DeployError("storage manager answered with something other than JSON") from exc
    failed = result.get("failed") or []
    if failed:
        paths = ", ".join(str(f.get("path", "?")) for f in failed[:5])
        more = f" and {len(failed) - 5} more" if len(failed) > 5 else ""
        raise DeployError(f"{len(failed)} file(s) failed to upload: {paths}{more}")
    return int(result.get("uploaded", 0))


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
    parser.add_argument("--dist", default="dist")
    parser.add_argument("--repo-root", default=str(ROOT), help="checkout to deploy (default: this one); used for rollback")
    args = parser.parse_args(argv)

    try:
        env = os.environ
        token = env.get("DEPLOY_TOKEN", "")
        endpoint = env.get("DEPLOY_ENDPOINT", "") or DEFAULT_ENDPOINT
        public_url = env.get(TARGET_URL_ENV[args.target], "")
        folder = env.get(TARGET_FOLDER_ENV[args.target], "") or DEFAULT_FOLDER[args.target]

        # 1. Credentials/config first: nothing below touches the network without them.
        if not args.dry_run:
            missing = [
                name
                for name, value in (
                    ("DEPLOY_TOKEN", token),
                    (TARGET_URL_ENV[args.target], public_url),
                    (TARGET_FOLDER_ENV[args.target], folder),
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
        print(f"package: {len(names)} files, {len(body) / 1e6:.1f} MB zip (source maps excluded)")
        print(f"folder:  {folder or '(not set)'} via {endpoint}")
        print(f"token:   {'set' if token else 'not set (not needed for --dry-run)'}")

        if args.dry_run:
            print("dry run: all checks passed, nothing uploaded")
            return 0

        uploaded = upload(endpoint, token, folder, body)
        print(f"uploaded: {uploaded} files")
        verify_live(public_url, version["sha"])
        print(f"deployed: {public_url}\nlive sha: {version['sha']}")
        return 0
    except DeployError as exc:
        print(f"deploy refused: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
