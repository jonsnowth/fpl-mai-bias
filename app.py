"""FPL MAI BIAS: entry point (`python app.py`).

The code lives in fpl_engine/: service.py builds the data, server.py serves the
HTTP API and static files. Names are re-exported here for existing imports.
"""

from fpl_engine.server import (  # noqa: F401
    ADMIN_TOKEN,
    CLIENT_ERRORS,
    SERVICE,
    STATIC_DIR,
    FPLRequestHandler,
    run_server,
)
from fpl_engine.service import (  # noqa: F401
    RESP_CACHE_MAX_ENTRIES,
    RESP_CACHE_MAX_STALE_S,
    THAI_NAME_ALIASES,
    FPLService,
)

if __name__ == "__main__":
    run_server()
