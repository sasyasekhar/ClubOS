from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, select

from app.config.database import SessionLocal
from app.models import ActivityReview, ActivityRevision, ClubMembership, RepresentativeApplication
from app.models.club_review import ClubReview
from app.models.enums import ActivityRevisionStatus as Status, ClubRole, ClubStatus
from app.models.notification_read import NotificationRead
from test_academic_year_closure_workflow import add_activity, client, scenario


@pytest.fixture(autouse=True)
def remove_approval_records(scenario):
    yield
    with SessionLocal.begin() as db:
        db.execute(delete(NotificationRead).where(NotificationRead.account_id.in_(scenario.accounts.values())))
        db.execute(delete(ClubReview).where(ClubReview.admin_account_id == scenario.accounts["admin"]))
        db.execute(delete(RepresentativeApplication).where(RepresentativeApplication.school_id == scenario.schools["own"]))


def queue(client, scenario, status):
    result = client.get("/workspace/approvals/activities", headers=scenario.auth("student"))
    assert result.status_code == 200, result.text
    return result.json()[status]["items"]


def review(client, scenario, path, decision, comments):
    result = client.post(path + "/review", headers={**scenario.auth("teacher"), "Idempotency-Key": str(uuid4())},
                         json={"decision": decision, "comments": comments})
    assert result.status_code == 201, result.text
    return UUID(result.json()["review_id"])


def draft_path(club, activity, revision):
    return f"/clubs/{club}/activities/{activity}/revisions/{revision}"


@pytest.mark.parametrize("decision,replacement", [("REJECTED", False), ("REJECTED", True), ("APPROVED", False)])
def test_acknowledgement_preserves_review_and_publication(client, scenario, decision, replacement):
    with SessionLocal.begin() as db:
        statuses = (Status.APPROVED, Status.PENDING) if replacement else (Status.PENDING,)
        club, activity, revisions = add_activity(db, scenario, *statuses)
    path = draft_path(club, activity, revisions[-1])
    comments = "Explain the sampling method."
    review_id = review(client, scenario, path, decision, comments)
    row, = queue(client, scenario, decision)
    assert (row["comments"], row["reviewer"]) == (comments, "teacher")
    read = f"/notifications/{row['event_key']}/read"
    assert client.post(read, headers=scenario.auth("replacement")).status_code == 404
    for _ in range(2):
        assert client.post(read, headers=scenario.auth("student")).status_code == 204
    assert queue(client, scenario, decision) == []

    with SessionLocal() as db:
        record = db.get(ActivityReview, review_id)
        assert record.comments == comments
        assert record.actor_account_id == scenario.accounts["teacher"]
        assert db.get(ActivityRevision, revisions[-1]).status == decision
    assert client.get(path, headers=scenario.auth("student")).json()["reviews"]["items"][0]["comments"] == comments
    visible = client.get(f"/workspace/clubs/{club}/details", headers=scenario.auth("student")).json()["activities"]["items"]
    assert [item["revision_id"] for item in visible] == ([str(revisions[0])] if replacement or decision == "APPROVED" else [])


def test_correction_disappears_only_after_submit_and_next_review_returns(client, scenario):
    with SessionLocal.begin() as db:
        club, activity, (original,) = add_activity(db, scenario, Status.PENDING)
    source = draft_path(club, activity, original)
    original_review = review(client, scenario, source, "CHANGES_REQUESTED", "Add a materials list.")
    student = scenario.auth("student")
    assert queue(client, scenario, "CHANGES_REQUESTED")[0]["revision_id"] == str(original)
    assert client.get(source, headers=student).json()["correction_draft_id"] is None
    values = {"title":"Robotics plan", "description":"Materials list", "activity_date":"2026-11-30"}
    key = str(uuid4())
    for _ in range(2):
        created = client.post(source + "/correct", headers={**student, "Idempotency-Key":key}, json=values)
        assert created.status_code == 201, created.text
    draft_id = created.json()["revision_id"]
    draft = draft_path(club, activity, draft_id)
    assert client.get(source, headers=student).json()["correction_draft_id"] == draft_id
    assert queue(client, scenario, "CHANGES_REQUESTED")
    for version, description in enumerate((None, "Updated materials list")):
        saved = client.put(draft + "/autosave", headers={**student, "Idempotency-Key":str(uuid4())},
                           json={**values, "description":description, "expected_version":version})
        assert saved.status_code == 200, saved.text
        assert queue(client, scenario, "CHANGES_REQUESTED")
        if version == 0:
            assert client.post(draft + "/submit", headers=student).status_code == 422
            assert queue(client, scenario, "CHANGES_REQUESTED")
    for _ in range(2):
        assert client.post(draft + "/submit", headers=student).status_code == 200
    assert queue(client, scenario, "CHANGES_REQUESTED") == []
    pending, = queue(client, scenario, "PENDING")
    assert pending["revision_id"] == draft_id and pending["event_key"] is None
    review(client, scenario, draft, "CHANGES_REQUESTED", "Add the safety briefing.")
    new_correction, = queue(client, scenario, "CHANGES_REQUESTED")
    assert new_correction["revision_id"] == draft_id
    assert new_correction["comments"] == "Add the safety briefing."
    with SessionLocal() as db:
        assert len(db.scalars(select(ActivityRevision.id).where(ActivityRevision.activity_id == activity)).all()) == 2
        assert db.get(ActivityReview, original_review).comments == "Add a materials list."


def test_club_feed_merges_pending_and_publications_with_role_and_school_scope(client, scenario):
    with SessionLocal.begin() as db:
        club, _, (published, pending) = add_activity(db, scenario, Status.APPROVED, Status.PENDING)
        other_club, _, (other_publication, _) = add_activity(db, scenario, Status.APPROVED, Status.PENDING)
        db.execute(delete(ClubMembership).where(ClubMembership.club_id == other_club, ClubMembership.role == ClubRole.STUDENT_REP))
    path = f"/workspace/clubs/{club}/details"
    for actor in ("student", "teacher", "replacement", "admin"):
        result = client.get(path, headers=scenario.auth(actor))
        assert result.status_code == 200, result.text
        data = result.json()
        expected = (pending, published) if actor in ("student", "teacher") else (published,)
        assert [r["revision_id"] for r in data["activities"]["items"]] == list(map(str, expected))
        assert data["can_add"] == (actor == "student")
        assert data["can_review"] == (actor == "teacher")
        assert data["representatives"]["TEACHER_REP"] == "teacher"
    assert client.get(path, headers=scenario.auth("other_teacher")).status_code == 404
    assert client.get("/workspace/approvals/activities", headers=scenario.auth("teacher")).status_code == 403
    recent = client.get("/workspace/club-activity", headers=scenario.auth("student")).json()
    assert recent["own_count"] == 2
    assert [item["revision_id"] for item in recent["own"]] == list(map(str, (pending, published)))
    assert [item["revision_id"] for item in recent["other"]] == [str(other_publication)]



def test_other_approval_tabs_use_existing_club_and_position_decisions(client, scenario):
    with SessionLocal.begin() as db:
        requested_club, _, _ = add_activity(db, scenario, club_status=ClubStatus.PENDING)
        position_club, _, _ = add_activity(db, scenario)
        db.execute(delete(ClubMembership).where(ClubMembership.club_id == position_club,
                                                ClubMembership.role == ClubRole.STUDENT_REP))
    student = scenario.auth("student")
    clubs = "/workspace/approvals/clubs"
    positions = "/workspace/approvals/positions"
    pending_club, = client.get(clubs, headers=student).json()["PENDING"]["items"]
    assert pending_club["club_id"] == str(requested_club)
    result = client.post(f"/clubs/{requested_club}/reviews", json={"decision":"CHANGES_REQUESTED","comments":"Add a club plan."},
                         headers={**scenario.auth("admin"), "Idempotency-Key":str(uuid4())})
    assert result.status_code == 201, result.text
    item, = client.get(clubs, headers=student).json()["CHANGES_REQUESTED"]["items"]
    assert item["comments"] == "Add a club plan."

    applications = f"/clubs/{position_club}/representative-applications"
    result = client.post(applications, headers={**student, "Idempotency-Key":str(uuid4())})
    assert result.status_code == 201, result.text
    application = result.json()["id"]
    pending_position, = client.get(positions, headers=student).json()["PENDING"]["items"]
    assert pending_position["id"] == application
    result = client.post(applications + f"/{application}/review", json={"decision":"REJECTED","comments":"Try again next year."},
                         headers={**scenario.auth("admin"), "Idempotency-Key":str(uuid4())})
    assert result.status_code == 200, result.text
    item, = client.get(positions, headers=student).json()["REJECTED"]["items"]
    assert item["comments"] == "Try again next year."
    assert client.post(f"/notifications/{item['event_key']}/read", headers=student).status_code == 204
    assert client.get(positions, headers=student).json()["REJECTED"]["items"] == []


def test_club_edit_targets_follow_revision_state_and_are_private(client, scenario):
    with SessionLocal.begin() as db:
        club, activity, (published,) = add_activity(db, scenario, Status.APPROVED)
    path = f"/workspace/clubs/{club}/details"

    def items(role):
        response = client.get(path, headers=scenario.auth(role))
        assert response.status_code == 200, response.text
        return response.json()["activities"]["items"]

    assert items("student")[0]["can_replace"]
    source = draft_path(club, activity, published)
    values = {"title":"Revised field plan", "description":"New plan", "activity_date":"2026-11-30"}
    for role in ("teacher", "replacement", "other_teacher"):
        response = client.post(source + "/replace", headers={**scenario.auth(role), "Idempotency-Key":str(uuid4())}, json=values)
        assert response.status_code == 403
    student = scenario.auth("student")
    result = client.post(source + "/replace", headers={**student,"Idempotency-Key":str(uuid4())}, json=values)
    assert result.status_code == 201, result.text
    draft = result.json()["revision_id"]
    rows = {entry["status"]:entry for entry in items("student")}
    assert rows["DRAFT"]["edit_revision_id"] == draft
    assert rows["APPROVED"]["edit_revision_id"] == draft
    for role in ("teacher", "replacement"):
        published_row, = items(role)
        assert "edit_revision_id" not in published_row
        assert str(published) == published_row["revision_id"]

    assert client.post(draft_path(club,activity,draft) + "/submit", headers=student).status_code == 200
    rows = {entry["status"]:entry for entry in items("student")}
    for status in ("APPROVED", "PENDING"):
        assert rows[status]["edit_revision_id"] is None
        assert not rows[status]["can_replace"]


def test_school_directory_orders_current_publications_and_searches_past_first_page(client, scenario):
    from datetime import datetime, timedelta, timezone
    from app.models import Activity, Club

    with SessionLocal.begin() as db:
        stamp = datetime.now(timezone.utc)
        fixtures = {}
        for name, state, age in [
            ("Older publication", Status.APPROVED, 5), ("Newest publication", Status.APPROVED, 2),
            ("Private pending activity", Status.PENDING, 0), ("No activities", None, 0),
            ("Hidden rejected activity", Status.REJECTED, 0),
        ]:
            club, activity, _ = add_activity(db, scenario, *((state,) if state else ()))
            db.get(Club, club).name = name
            db.get(Activity, activity).created_at = stamp - timedelta(days=age)
            fixtures[name] = club

    path = "/workspace/school-clubs"
    teacher = scenario.auth("teacher")

    def page(**params):
        result = client.get(path, headers=teacher, params={"recent":True,"limit":3,**params})
        assert result.status_code == 200, result.text
        return result.json()

    first = page()
    second = page(after=first["next_cursor"])
    names = [record["name"] for record in first["items"] + second["items"]]
    assert names[:2] == ["Newest publication","Older publication"]
    assert names[2:] == sorted(names[2:], key=fixtures.get, reverse=True)
    assert second["next_cursor"] is None
    assert page(q="Hidden rejected")["items"][0]["name"] == "Hidden rejected activity"
    assert client.get(path, headers=teacher, params={"recent":True,"after":"malformed"}).status_code == 422
