from datetime import timedelta
from hashlib import sha256
from io import BytesIO
from uuid import NAMESPACE_URL, uuid4, uuid5

from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import func, or_, select, update

from app.models import Account, AuditLog, Club, IdentityImage
from app.models.enums import AccountType, ClubStatus
from app.services.activity_attachments import read_verified_object
from app.services.activity_publications import publication_school
from app.services.attachment_scanning import ScannerUnavailable, ScanVerdict
from app.services.club_appearance import authorize_club_appearance
from app.services.club_registration import ClubRequestError
from app.services.dashboard import get_dashboard_club
from app.services.operation_receipts import find_receipt, stage_receipt
from app.services.storage import StorageError

MAX_UPLOAD_BYTES = 2 * 1024 * 1024
MAX_SIDE = 4096
MAX_PIXELS = 12_000_000
OUTPUT_SIDE = 384


def clean_scan(scanner, content):
    try:
        if scanner is None:
            raise ScannerUnavailable()
        if scanner.scan(content) != ScanVerdict.CLEAN:
            raise ClubRequestError(422, "This image did not pass the safety scan.")
    except ScannerUnavailable as exc:
        raise ClubRequestError(503, "Image scanning is unavailable. Try again later.") from exc


def normalize_image(content, media_type, x, y, zoom, scanner):
    expected = {"image/jpeg": ("JPEG", b"\xff\xd8\xff"), "image/png": ("PNG", b"\x89PNG\r\n\x1a\n")}.get(media_type)
    if not expected or not content.startswith(expected[1]):
        raise ClubRequestError(415, "Choose a JPEG or PNG image.")
    clean_scan(scanner, content)
    try:
        with Image.open(BytesIO(content), formats=[expected[0]]) as image:
            if (max(image.size) > MAX_SIDE or image.width * image.height > MAX_PIXELS):
                raise ClubRequestError(422, "Use an image no larger than 4096 pixels per side and 12 megapixels.")
            if getattr(image, "is_animated", False) or image.get_format_mimetype() == "image/apng":
                raise ClubRequestError(422, "Animated images are not supported.")
            image.verify()
        with Image.open(BytesIO(content), formats=[expected[0]]) as image:
            oriented = ImageOps.exif_transpose(image).convert("RGBA")
            side = min(oriented.size) * 100 / zoom
            left, top = (oriented.width - side) * x / 100, (oriented.height - side) * y / 100
            cropped = oriented.resize((OUTPUT_SIDE, OUTPUT_SIDE), Image.Resampling.LANCZOS,
                                     box=(left, top, left + side, top + side))
            output = BytesIO()
            clean = Image.new("RGBA", cropped.size)
            clean.paste(cropped)
            clean.save(output, format="PNG")
    except (UnidentifiedImageError, OSError, ValueError, SyntaxError, Image.DecompressionBombError) as exc:
        raise ClubRequestError(422, "This image is corrupt or cannot be decoded.") from exc
    content = output.getvalue()
    clean_scan(scanner, content)
    return content


def profile_allowed(viewer):
    if viewer is None or not viewer.is_active or viewer.account_type == AccountType.PLATFORM_OWNER:
        raise ClubRequestError(403, "Profile pictures are unavailable for this account.")


def lock_owner(db, viewer, club_id):
    if club_id is not None:
        authorize_club_appearance(db, viewer, club_id)
    else:
        account = db.scalar(select(Account).where(Account.id == viewer.id).with_for_update()
                            .execution_options(populate_existing=True))
        profile_allowed(account)


def active_image(kind, owner):
    return select(IdentityImage).where(IdentityImage.kind == kind, IdentityImage.owner_id == owner,
                                       IdentityImage.state == "active")


def retire_profile(db, owner):
    db.execute(update(IdentityImage).where(IdentityImage.kind == "profile", IdentityImage.owner_id == owner,
                                          IdentityImage.state != "retired").values(state="retired"))


def change_image(db, storage, viewer, club_id, key, content=None):
    actor = viewer.id
    kind, owner = ("club", club_id) if club_id else ("profile", actor)
    action = "IDENTITY_IMAGE_REMOVED" if content is None else "IDENTITY_IMAGE_SAVED"
    operation = uuid5(NAMESPACE_URL, f"clubos:image:{kind}:{owner}:{actor}:{key}")
    fingerprint = {"sha256": sha256(content).hexdigest() if content is not None else None}

    lock_owner(db, viewer, club_id)
    if find_receipt(db, operation, action, fingerprint, ClubRequestError) is not None:
        return
    staged = None
    if content is not None:
        image_id = uuid4()
        db.add(IdentityImage(id=image_id, kind=kind, owner_id=owner, state="staged"))
        # Keep a durable cleanup record even if storage succeeds but the later transaction fails.
        db.commit()
        lock_owner(db, viewer, club_id)
        staged = db.scalar(select(IdentityImage).where(IdentityImage.id == image_id,
                                                         IdentityImage.state == "staged").with_for_update())
        if staged is None:
            raise ClubRequestError(409, "Retry uploading this image.")
        if find_receipt(db, operation, action, fingerprint, ClubRequestError) is not None:
            staged.state = "retired"
            db.commit()
            return
        storage.put(staged.storage_key, content, "image/png")

    previous = db.scalar(active_image(kind, owner).with_for_update())
    if previous is not None:
        previous.state = "retired"
        db.flush()
    if staged is not None:
        staged.state = "active"
        staged.scan_passed_at = db.scalar(select(func.clock_timestamp()))
        staged.size_bytes = len(content)
        staged.content_sha256 = fingerprint["sha256"]
    if staged is not None or previous is not None:
        db.add(AuditLog(id=operation, actor_account_id=actor, action=action,
                        entity_type="club" if club_id else "account", entity_id=str(owner)))
    stage_receipt(db, operation, action, fingerprint)
    db.commit()


def read_image(db, storage, viewer, club_id):
    if club_id is None:
        profile_allowed(viewer)
        kind, owner = "profile", viewer.id
    else:
        school = publication_school(db, viewer)
        club = db.scalar(select(Club).where(Club.id == club_id, Club.school_id == school))
        if club is None:
            raise ClubRequestError(404, "Club not found.")
        if club.status != ClubStatus.ACTIVE:
            get_dashboard_club(db, viewer, club_id)
        kind, owner = "club", club_id
    image = db.scalar(active_image(kind, owner).where(IdentityImage.scan_passed_at.is_not(None))
                      .with_for_update(read=True))
    if image is None:
        raise ClubRequestError(404, "No image is available.")
    return read_verified_object(storage, image.storage_key, image.size_bytes, image.content_sha256)


def clean_identity_images(db, storage, now, limit, dry_run):
    stale = now - timedelta(hours=1)
    query = select(IdentityImage).where(or_(
        IdentityImage.state == "retired", (IdentityImage.state == "staged") & (IdentityImage.created_at <= stale),
    )).order_by(IdentityImage.created_at, IdentityImage.id).limit(limit)
    with db.begin():
        images = db.scalars(query if dry_run else query.with_for_update(skip_locked=True)).all()
        if dry_run:
            return {"identity_images_due":len(images)}
        removed = failed = 0
        for image in images:
            try:
                storage.delete(image.storage_key)
            except StorageError:
                failed += 1
                image.created_at = now
            else:
                db.delete(image)
                removed += 1
        return {"identity_images_removed":removed, "identity_image_failures":failed}
