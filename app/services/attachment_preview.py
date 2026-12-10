"""Run PDF rasterization outside the web process and return inert pixels."""
from pathlib import Path
import subprocess
import sys
from threading import BoundedSemaphore

from app.services.activity_drafts import ActivityError

PDF_SLOTS = BoundedSemaphore(2)


def pdf_page(content: bytes, page: int, thumbnail: bool) -> tuple[bytes, int]:
    if not PDF_SLOTS.acquire(blocking=False):
        raise ActivityError(503, "PDF preview is busy. Try again.")
    try:
        worker = Path(__file__).with_name("pdf_preview_worker.py")
        rendered = subprocess.run(
            [sys.executable, "-I", str(worker), str(page), "240" if thumbnail else "1500"],
            input=content, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=7,
            env={}, cwd="/",
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise ActivityError(415, "Safe PDF preview is unavailable. Use Download PDF to open a copy.") from exc
    finally:
        PDF_SLOTS.release()
    if rendered.returncode == 2:
        raise ActivityError(404, "PDF page not found.")
    if rendered.returncode or rendered.stdout[4:12] != b"\x89PNG\r\n\x1a\n":
        raise ActivityError(415, "Safe PDF preview is unavailable. Use Download PDF to open a copy.")
    return rendered.stdout[4:], int.from_bytes(rendered.stdout[:4], "big")
