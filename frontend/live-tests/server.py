"""FastAPI entry point for the isolated browser regression server."""
import uvicorn

from app.config.settings import settings
from app.main import app
from app.services.attachment_scanning import ScanVerdict, get_attachment_scanner


class BrowserFixtureScanner:
    def scan(self, content):
        return ScanVerdict.CLEAN


if __name__ == "__main__":
    if (settings.APP_ENV != "test" or settings.DB_NAME != "clubos_browser_test"
            or (settings.DB_HOST not in ("127.0.0.1", "localhost")
                and not settings.DB_HOST.startswith("/private/tmp/clubos-db."))):
        raise SystemExit("Use the isolated local browser fixture database.")
    app.dependency_overrides[get_attachment_scanner] = BrowserFixtureScanner
    uvicorn.run(app, host="127.0.0.1", port=8178, proxy_headers=False)
