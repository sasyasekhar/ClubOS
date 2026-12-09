from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from sqlalchemy.orm import Session
from starlette.concurrency import run_in_threadpool

from app.config.database import get_db
from app.models.account import Account
from app.routes.auth import PRIVATE_HEADERS, require_account
from app.services.activity_drafts import ActivityError
from app.services.attachment_scanning import AttachmentScanner, get_attachment_scanner
from app.services.club_registration import ClubRequestError
from app.services.identity_images import MAX_UPLOAD_BYTES, change_image, lock_owner, normalize_image, read_image
from app.services.storage import AttachmentStorage, ObjectMissing, StorageError, get_attachment_storage

router = APIRouter(prefix="/identity-images", tags=["Private identity images"])
IMAGE_HEADERS = {**PRIVATE_HEADERS, "X-Content-Type-Options": "nosniff",
                 "Cross-Origin-Resource-Policy": "same-origin"}


def target_club(scope, identifier):
    if scope == "profile" and identifier == "me":
        return None
    if scope == "clubs":
        try:
            return UUID(identifier)
        except ValueError:
            pass
    raise HTTPException(404, "Image unavailable.", headers=IMAGE_HEADERS)


def image_result(operation, *args):
    try:
        return operation(*args)
    except (ActivityError, ClubRequestError) as exc:
        raise HTTPException(exc.status_code, exc.detail, headers=IMAGE_HEADERS) from exc
    except ObjectMissing as exc:
        raise HTTPException(404, "Image unavailable.", headers=IMAGE_HEADERS) from exc
    except StorageError as exc:
        raise HTTPException(503, "Private image storage is unavailable.", headers=IMAGE_HEADERS) from exc


@router.get("/{scope}/{identifier}")
def get_identity_image(scope: Literal["profile", "clubs"], identifier: str,
                       viewer: Account = Depends(require_account), db: Session = Depends(get_db),
                       storage: AttachmentStorage = Depends(get_attachment_storage)):
    club = target_club(scope, identifier)
    content = image_result(read_image, db, storage, viewer, club)
    return Response(content, media_type="image/png", headers=IMAGE_HEADERS)


@router.put("/{scope}/{identifier}", status_code=204)
async def upload_identity_image(scope: Literal["profile", "clubs"], identifier: str, request: Request,
                                key: Annotated[UUID, Header(alias="Idempotency-Key")],
                                x: Annotated[int, Query(ge=0, le=100)] = 50,
                                y: Annotated[int, Query(ge=0, le=100)] = 50,
                                zoom: Annotated[int, Query(ge=100, le=300)] = 100,
                                viewer: Account = Depends(require_account), db: Session = Depends(get_db),
                                scanner: AttachmentScanner | None = Depends(get_attachment_scanner),
                                storage: AttachmentStorage = Depends(get_attachment_storage)):
    club = target_club(scope, identifier)
    media_type = request.headers.get("content-type")
    if media_type not in ("image/jpeg", "image/png"):
        raise HTTPException(415, "Choose a JPEG or PNG image.", headers=IMAGE_HEADERS)
    # Release shared authentication locks before taking the exclusive owner lock.
    await run_in_threadpool(db.commit)
    await run_in_threadpool(image_result, lock_owner, db, viewer, club)
    await run_in_threadpool(db.commit)
    source = bytearray()
    async for chunk in request.stream():
        if len(source) + len(chunk) > MAX_UPLOAD_BYTES:
            raise HTTPException(413, "Choose an image no larger than 2 MiB.", headers=IMAGE_HEADERS)
        source.extend(chunk)
    content = await run_in_threadpool(image_result, normalize_image, bytes(source), media_type, x, y, zoom, scanner)
    await run_in_threadpool(image_result, change_image, db, storage, viewer, club, key, content)
    return Response(status_code=204, headers=IMAGE_HEADERS)


@router.delete("/{scope}/{identifier}", status_code=204)
def remove_identity_image(scope: Literal["profile", "clubs"], identifier: str,
                          key: Annotated[UUID, Header(alias="Idempotency-Key")],
                          viewer: Account = Depends(require_account), db: Session = Depends(get_db)):
    club = target_club(scope, identifier)
    db.commit()
    image_result(change_image, db, None, viewer, club, key)
    return Response(status_code=204, headers=IMAGE_HEADERS)
