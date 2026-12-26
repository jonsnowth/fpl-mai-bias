"""Set every frontend cache-bust version from file content hashes (run by deploy.bat).

  static/tabs/*.js          -> TAB_MODULE_V in app.js
  lazy-extras.js            -> ?v= in app.js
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
    changed: list[str] = []

    tabs = sorted((STATIC / "tabs").glob("*.js"))
    if sub(app, r'const TAB_MODULE_V = [^;]+;', f'const TAB_MODULE_V = "{h(*tabs)}";'):
        changed.append("app.js (tabs)")
    if sub(app, r'/lazy-extras\.js\?v=[\w]+', f'/lazy-extras.js?v={h(STATIC / "lazy-extras.js")}'):
        changed.append("app.js (lazy-extras)")

    for name in ("app.js", "styles.css", "styles-extra.css", "firebase-sync.js"):
        pat = r'/' + re.escape(name) + r'\?v=[\w]+'
        if sub(idx, pat, f'/{name}?v={h(STATIC / name)}'):
            changed.append(f"index.html ({name})")

    shell = [idx, app, css, STATIC / "styles-extra.css", STATIC / "lazy-extras.js", STATIC / "firebase-sync.js", *tabs]
    if sub(sw, r'const CACHE_NAME = "fpl-pro-shell-[\w]+";', f'const CACHE_NAME = "fpl-pro-shell-{h(*shell)}";'):
        changed.append("sw.js")

    print("bump_versions:", ", ".join(changed) if changed else "up to date")


if __name__ == "__main__":
    main()
