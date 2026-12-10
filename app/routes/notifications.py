from fastapi import APIRouter, Depends, HTTPException, Path, Query, Response
from sqlalchemy.orm import Session

from app.config.database import get_db
from app.models import Account
from app.routes.auth import PRIVATE_HEADERS, require_account
from app.schemas.notifications import NotificationCount, NotificationPage
from app.services.activity_drafts import ActivityError
from app.services.notifications import inbox, mark_read, unread_count

router = APIRouter(prefix="/notifications", tags=["Notifications"])


def _private_result(response, operation, *args):
    response.headers.update(PRIVATE_HEADERS)
    try:
        return operation(*args)
    except ActivityError as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=PRIVATE_HEADERS) from exc


@router.get("", response_model=NotificationPage)
def list_notifications(
    response: Response,
    after: str | None = Query(default=None, max_length=200),
    limit: int = Query(default=20, ge=1, le=50),
    viewer: Account = Depends(require_account),
    db: Session = Depends(get_db),
):
    return _private_result(response, inbox, db, viewer, after, limit)


@router.get("/unread-count", response_model=NotificationCount)
def count_notifications(response: Response, viewer: Account = Depends(require_account), db: Session = Depends(get_db)):
    return {"unread_count": _private_result(response, unread_count, db, viewer)}


@router.post("/read-all", status_code=204)
def read_all(response: Response, viewer: Account = Depends(require_account), db: Session = Depends(get_db)):
    response.headers["X-ClubOS-Unread-Count"] = str(_private_result(response, mark_read, db, viewer, None))


@router.post("/{key}/read", status_code=204)
def read_one(
    response: Response,
    key: str = Path(max_length=120, pattern=r"^[a-z_]+\.[0-9a-f.-]+$"),
    destination: str | None = Query(default=None, max_length=350),
    viewer: Account = Depends(require_account),
    db: Session = Depends(get_db),
):
    response.headers["X-ClubOS-Unread-Count"] = str(_private_result(response, mark_read, db, viewer, key, destination))
