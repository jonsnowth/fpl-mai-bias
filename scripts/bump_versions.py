"""Set every frontend cache-bust version from file content hashes (run by deploy.bat).

  static/tabs/*.js          -> TAB_MODULE_V in core/api-swr.js
  lazy-extras.js            -> ?v= in core/api-swr.js
  core/*.js / tabs/pitch.js
  app.js / styles.css /
  firebase-sync.js          -> ?v= in index.html
  everything above          -> CACHE_NAME in sw.js

Idempotent: a file's own version string never feeds its own hash, so a second run changes nothing.
Prints the files it changed.
"""

from __future__ import annotations

import hashlib
import re
import sys
from pathlib import Path

STATIC = Path(__file__).resolve().parent.parent / "static"


def h(*paths: Path) -> str:
    d = hashlib.sha256()
    for p in paths:
        d.update(p.read_bytes())
    return d.hexdigest()[:8]


def sub(path: Path, pattern: str, repl: str) -> bool:
    text = path.read_text(encoding="utf-8")
    new, n = re.subn(pattern, repl, text)
    if n == 0:
        sys.exit(f"bump_versions: pattern not found in {path.name}: {pattern}")
    if new != text:
        path.write_bytes(new.encode("utf-8"))
        return True
    return False


def main() -> None:
    app, css, idx, sw = (STATIC / n for n in ("app.js", "styles.css", "index.html", "sw.js"))
    api_swr = STATIC / "core" / "api-swr.js"
    changed: list[str] = []

    core_files = sorted((STATIC / "core").glob("*.js"))
    tabs = sorted((STATIC / "tabs").glob("*.js"))
    if sub(api_swr, r'const TAB_MODULE_V = [^;]+;', f'const TAB_MODULE_V = "{h(*tabs)}";'):
        changed.append("core/api-swr.js (tabs)")
    if sub(api_swr, r'/lazy-extras\.js\?v=[\w]+', f'/lazy-extras.js?v={h(STATIC / "lazy-extras.js")}'):
        changed.append("core/api-swr.js (lazy-extras)")

    index_assets = [
        *[f"core/{p.name}" for p in core_files],
        "tabs/pitch.js",
        "app.js",
        "styles.css",
        "styles-extra.css",
        "compact-ui.css",
        "firebase-sync.js",
    ]
    for rel in index_assets:
        pat = r'/' + re.escape(rel) + r'\?v=[\w]+'
        if sub(idx, pat, f'/{rel}?v={h(STATIC / rel)}'):
            changed.append(f"index.html ({rel})")

    shell = [STATIC / "compact-ui.css", idx, *core_files, app, css, STATIC / "styles-extra.css", STATIC / "lazy-extras.js", STATIC / "firebase-sync.js", *tabs]
    if sub(sw, r'const CACHE_NAME = "fpl-pro-shell-[\w]+";', f'const CACHE_NAME = "fpl-pro-shell-{h(*shell)}";'):
        changed.append("sw.js")

    print("bump_versions:", ", ".join(changed) if changed else "up to date")


if __name__ == "__main__":
    main()
