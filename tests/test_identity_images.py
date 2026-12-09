from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from io import BytesIO
from uuid import uuid4

import pytest
from PIL import Image, PngImagePlugin
from sqlalchemy import delete, select

from app.config.database import SessionLocal
from app.main import app
from app.models import Account, AccountDeletion, Club, IdentityImage
from app.security.password import hash_password
from app.services.attachment_scanning import ScannerUnavailable, ScanVerdict, get_attachment_scanner
from app.services.identity_images import clean_identity_images
from app.services.storage import get_attachment_storage
from app.services.storage.memory import MemoryAttachmentStorage
from test_academic_year_closure_workflow import add_activity, client, designated, scenario, set_request_deadline
from test_admin_impersonation import clean_impersonation_history, start


PROFILE = "/identity-images/profile/me"


@pytest.fixture
def store(monkeypatch, scenario):
    storage = MemoryAttachmentStorage()
    monkeypatch.setitem(app.dependency_overrides, get_attachment_storage, lambda: storage)
    yield storage
    with SessionLocal.begin() as db:
        db.execute(delete(IdentityImage).where(IdentityImage.owner_id.in_(scenario.accounts.values())))
        db.execute(delete(AccountDeletion).where(AccountDeletion.account_id.in_(scenario.accounts.values())))
        db.execute(delete(IdentityImage).where(IdentityImage.kind == "club", IdentityImage.owner_id.in_(
            select(Club.id).where(Club.school_id.in_(scenario.schools.values())))))


def png(colour="green", size=(125, 72)):
    file = BytesIO()
    metadata = PngImagePlugin.PngInfo()
    metadata.add_text("Comment", "private fixture metadata")
    Image.new("RGB", size, colour).save(file, format="PNG", pnginfo=metadata)
    return file.getvalue()


def headers(scenario, role="student", key=None):
    return {**scenario.auth(role), "Idempotency-Key":str(key or uuid4()), "Content-Type":"image/png"}


def test_profile_replacement_and_removal_are_private(client, scenario, store):
    assert client.get(PROFILE,headers=scenario.auth("student")).status_code == 404
    key = uuid4()
    for _ in range(2):
        assert client.put(PROFILE+"?zoom=150&x=20",headers=headers(scenario,key=key),content=png()).status_code == 204
    result = client.get(PROFILE,headers=scenario.auth("student"))
    assert result.status_code == 200 and result.headers["cache-control"] == "private, no-store"
    with Image.open(BytesIO(result.content)) as image:
        assert image.size == (384,384) and not image.info
    assert client.get(PROFILE,headers=scenario.auth("teacher")).status_code == 404
    assert client.get(PROFILE,headers=scenario.auth("owner")).status_code == 403
    other_profile = PROFILE.replace("me",str(scenario.accounts["student"]))
    assert client.get(other_profile,headers=scenario.auth("teacher")).status_code == 404
    assert client.put(PROFILE,headers=headers(scenario),content=png("orange")).status_code == 204
    assert client.get(PROFILE,headers=scenario.auth("student")).content != result.content
    assert client.delete(PROFILE,headers=headers(scenario)).status_code == 204
    assert client.get(PROFILE,headers=scenario.auth("student")).status_code == 404
    with SessionLocal() as db:
        assert clean_identity_images(db, store, datetime.now(timezone.utc), 10, False)["identity_images_removed"] == 2
    assert not list(store.iter_keys("identity-images"))


def test_image_validation_and_scan_fail_closed(client, scenario, store, monkeypatch):
    for content, status in [(b"<svg/>",415),(png()[:60],422),(png(size=(4097,1)),422),
                            (b"x" * (2 * 1024 * 1024 + 1),413)]:
        assert client.put(PROFILE,headers=headers(scenario),content=content).status_code == status
    class Unsafe:
        def scan(self, content):
            return ScanVerdict.UNSAFE
    class Unavailable:
        def scan(self, content):
            raise ScannerUnavailable()
    for scanner, status in [(Unsafe(),422),(Unavailable(),503),(None,503)]:
        monkeypatch.setitem(app.dependency_overrides,get_attachment_scanner,lambda:scanner)
        assert client.put(PROFILE,headers=headers(scenario),content=png()).status_code == status
    assert not list(store.iter_keys("identity-images"))


def test_club_logos_respect_school_role_and_deadline(client, scenario, store, designated):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario)
    url = f"/identity-images/clubs/{club}"
    assert client.put(url,headers=headers(scenario,"teacher"),content=png()).status_code == 403
    assert client.put(url,headers=headers(scenario),content=png()).status_code == 204
    assert client.get(url,headers=scenario.auth("replacement")).status_code == 200
    assert client.get(url,headers=scenario.auth("other_teacher")).status_code == 404
    assert client.put(url,headers=headers(scenario),content=png("red")).status_code == 204
    assert client.delete(url,headers=headers(scenario)).status_code == 204
    assert client.get(url,headers=scenario.auth("teacher")).status_code == 404
    deadline = scenario.request(client).json()["id"]
    set_request_deadline(deadline)
    assert client.put(url,headers=headers(scenario),content=png()).status_code == 409


def test_concurrent_images_and_profile_deactivation(client, scenario, store):
    password = "Fixture-password-392"
    with SessionLocal.begin() as db:
        db.get(Account,scenario.accounts["student"]).password_hash = hash_password(password)
    def upload(colour):
        return client.put(PROFILE,headers=headers(scenario),content=png(colour)).status_code
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(upload,["blue","green"])) == [204,204]
    with SessionLocal() as db:
        assert [image.state for image in db.scalars(select(IdentityImage).where(
            IdentityImage.owner_id == scenario.accounts["student"],IdentityImage.state == "active"))] == ["active"]
    result = client.post("/account/deletion",headers=scenario.auth("student") | {"Idempotency-Key":str(uuid4())},
                         json={"password":password,"confirm":True})
    assert result.status_code == 200, result.text
    assert client.get(PROFILE,headers=scenario.auth("student")).status_code == 401
    with SessionLocal() as db:
        assert clean_identity_images(db,store,datetime.now(timezone.utc),10,False)["identity_images_removed"] == 2


def test_impersonation_cannot_view_or_replace_profile(client, scenario, store):
    assert start(client,scenario,target="student").status_code == 201
    assert client.get(PROFILE,headers=scenario.auth("admin")).status_code == 403
    assert client.put(PROFILE,headers=headers(scenario,"admin"),content=png()).status_code == 403


def test_interrupted_write_leaves_a_recoverable_storage_record(client, scenario, store, monkeypatch):
    from datetime import timedelta
    from app.services.storage import StorageError

    put = store.put
    def interrupted(key, content, media_type):
        put(key, content, media_type)
        raise StorageError("Fixture interrupted after writing the object.")

    monkeypatch.setattr(store,"put",interrupted)
    assert client.put(PROFILE,headers=headers(scenario),content=png()).status_code == 503
    assert client.get(PROFILE,headers=scenario.auth("student")).status_code == 404
    assert len(list(store.iter_keys("identity-images"))) == 1
    with SessionLocal() as db:
        assert clean_identity_images(db,store,datetime.now(timezone.utc)+timedelta(hours=2),10,False)[
            "identity_images_removed"] == 1
    assert not list(store.iter_keys("identity-images"))


def test_jpeg_exif_and_animated_png(client, scenario, store):
    source = BytesIO()
    image = Image.new("RGB",(80,45),"blue")
    exif = image.getexif()
    exif[274] = 6
    exif[270] = "private metadata"
    image.save(source,format="JPEG",exif=exif)
    jpeg = headers(scenario) | {"Content-Type":"image/jpeg"}
    assert client.put(PROFILE,headers=jpeg,content=source.getvalue()).status_code == 204
    response = client.get(PROFILE,headers=scenario.auth("student"))
    with Image.open(BytesIO(response.content)) as saved:
        assert saved.format == "PNG" and saved.size == (384,384)
        assert not saved.getexif() and not saved.info

    animated = BytesIO()
    frames = [Image.new("RGB",(40,40),colour) for colour in ("red","blue")]
    frames[0].save(animated,format="PNG",save_all=True,append_images=frames[1:],duration=100)
    assert client.put(PROFILE,headers=headers(scenario),content=animated.getvalue()).status_code == 422
    assert client.get(PROFILE,headers=scenario.auth("student")).content == response.content
