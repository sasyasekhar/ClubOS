from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from sqlalchemy import func, select

from app.config.database import SessionLocal
from app.models import ActivityRevision, AuditLog, Club, ClubMembership
from app.models.enums import AcademicYearStatus, ActivityRevisionStatus as Status, ClubRole, ClubStatus
from test_academic_year_closure_workflow import add_activity, client, designated, scenario, set_request_deadline
from test_academic_year_history import add_archived_year


def headers(scenario, actor="student", key=None):
    return {**scenario.auth(actor), "Idempotency-Key": str(key or uuid4())}


def edit_body(db, club_id, **changes):
    club = db.get(Club, club_id)
    expected = {field: getattr(club, field) for field in ("name", "description", "icon_key", "colour_key")}
    return {"expected": expected, "changes": {**expected, **changes}}


def test_combined_edit_is_scoped_atomic_and_replayable(client, scenario):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario)
        body = edit_body(db, club, name="Garden Workshop", description="Plan and plant the campus garden.",
                         icon_key="sprout", colour_key="olive")
        for school, year, actor in (("own", "active", "student"), ("other", "other", "other_teacher")):
            row = Club(school_id=scenario.schools[school], academic_year_id=scenario.years[year],
                       created_by=scenario.accounts[actor], name="Existing club", category="Science",
                       status=ClubStatus.ACTIVE)
            db.add(row)
        db.flush()
        other = row.id
    path = f"/clubs/{club}/details"
    for actor in ("teacher", "admin", "owner"):
        assert client.put(path, headers=headers(scenario, actor), json=body).status_code == 403
    assert client.put(f"/clubs/{other}/details", headers=headers(scenario), json=body).status_code == 404
    duplicate = {**body, "changes": {**body["changes"], "name": "EXISTING CLUB"}}
    result = client.put(path, headers=headers(scenario), json=duplicate)
    assert result.status_code == 409 and "already uses" in result.json()["detail"]
    forbidden = {**body, "changes": {**body["changes"], "school_id": str(uuid4())}}
    assert client.put(path, headers=headers(scenario), json=forbidden).status_code == 422
    key = uuid4()
    for _ in range(2):
        result = client.put(path, headers=headers(scenario, key=key), json=body)
        assert result.status_code == 200, result.text
        assert result.json() == body["changes"]
    assert client.put(path, headers=headers(scenario), json=body).status_code == 409
    with SessionLocal.begin() as db:
        assert db.scalar(select(func.count()).select_from(AuditLog).where(
            AuditLog.action == "CLUB_DETAILS_UPDATED", AuditLog.actor_account_id == scenario.accounts["student"],
            AuditLog.entity_id == str(club))) == 1
        member = db.scalar(select(ClubMembership).where(ClubMembership.club_id == club,
                                                       ClubMembership.role == ClubRole.STUDENT_REP))
        db.delete(member)
    assert client.put(path, headers=headers(scenario), json=body).status_code == 403


@pytest.mark.parametrize("status", [AcademicYearStatus.CLOSED, AcademicYearStatus.ARCHIVED])
def test_combined_edit_preserves_historical_records(client, scenario, status):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario)
        year = (add_archived_year(db, scenario.schools["own"]) if status == AcademicYearStatus.ARCHIVED
                else scenario.years["historical"])
        db.get(Club, club).academic_year_id = year
        body = edit_body(db, club, name="Historical edit")
    result = client.put(f"/clubs/{club}/details", headers=headers(scenario), json=body)
    assert result.status_code == 409
    with SessionLocal() as db:
        assert db.get(Club, club).name == body["expected"]["name"]


def test_combined_edit_and_drafts_respect_completion_cutoff(client, scenario, designated):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario, Status.DRAFT)
        body = edit_body(db, club, name="Past cutoff")
    closure = scenario.request(client)
    assert closure.status_code == 201, closure.text
    set_request_deadline(closure.json()["id"])
    result = client.put(f"/clubs/{club}/details", headers=headers(scenario), json=body)
    assert result.status_code == 409
    assert result.json()["detail"]["code"] == "ACADEMIC_YEAR_COMPLETION_WINDOW_ENDED"
    assert client.get(f"/workspace/clubs/{club}/drafts", headers=headers(scenario)).status_code == 403


def test_drafts_list_reports_saved_revisions_without_leaking_to_non_representatives(client, scenario):
    with SessionLocal.begin() as db:
        club, activity, (draft, _) = add_activity(db, scenario, Status.DRAFT, Status.PENDING)
    path = f"/workspace/clubs/{club}"
    auth = scenario.auth("student")
    result = client.get(path + "/drafts", headers=auth)
    assert result.status_code == 200, result.text
    assert client.get(path + "/details", headers=auth).json()["draft_count"] == 1
    first, = result.json()["items"]
    assert first["revision_id"] == str(draft)
    assert first["has_save_timestamp"] is False
    updated = client.put(f"/clubs/{club}/activities/{activity}/revisions/{draft}/autosave", headers=headers(scenario),
                         json={"title": "Updated saved draft", "expected_version": 0})
    assert updated.status_code == 200, updated.text
    saved, = client.get(path + "/drafts", headers=auth).json()["items"]
    assert saved["revision_id"] == first["revision_id"]
    assert saved["title"] == "Updated saved draft" and saved["has_save_timestamp"]
    assert saved["last_saved_at"] >= first["last_saved_at"]
    assert client.get(path + "/drafts", headers=scenario.auth("teacher")).status_code == 403
    with SessionLocal.begin() as db:
        member = db.scalar(select(ClubMembership).where(ClubMembership.club_id == club,
                                                       ClubMembership.role == ClubRole.STUDENT_REP))
        db.delete(member)
    assert client.get(path + "/drafts", headers=auth).status_code == 403
    details = client.get(path + "/details", headers=auth).json()
    assert details["draft_count"] is None and not details["activities"]["items"]


def test_club_context_exposes_only_the_latest_recoverable_publication(client, scenario):
    with SessionLocal.begin() as db:
        club, _, (older, previous, current) = add_activity(db, scenario, Status.DRAFT, Status.DRAFT, Status.APPROVED)
        now = datetime.now(timezone.utc)
        db.get(ActivityRevision, older).status = Status.APPROVED
        db.get(ActivityRevision, previous).status = Status.APPROVED
        db.get(ActivityRevision, older).superseded_at = now - timedelta(days=2)
        db.get(ActivityRevision, previous).superseded_at = now - timedelta(days=1)
        db.get(ActivityRevision, current).is_published = True
    path = f"/workspace/clubs/{club}/details"
    def current_feed(actor):
        result = client.get(path, headers=scenario.auth(actor))
        assert result.status_code == 200, result.text
        row, = result.json()["activities"]["items"]
        return row
    assert current_feed("student")["can_recover"] is True
    assert "can_recover" not in current_feed("teacher")
    with SessionLocal.begin() as db:
        latest = db.get(ActivityRevision, previous)
        latest.title = latest.description = latest.category = latest.activity_date = None
        latest.content_purged_at = now
    assert current_feed("student")["can_recover"] is False
