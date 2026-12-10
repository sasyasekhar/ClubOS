from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from threading import Barrier
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select

from app.config.database import SessionLocal
from app.models import ActivityReview, ActivityRevision, ClubMembership, ClubReview, NotificationRead, School, SchoolAdmin
from app.models.enums import ActivityRevisionStatus as Status, ClubRole
from test_academic_year_closure_finalization import run_finalization
from test_academic_year_closure_workflow import add_activity, client, designated, scenario, set_request_deadline
from test_academic_year_history import add_publication
from test_academic_year_rollover import sources
from test_admin_impersonation import clean_impersonation_history, start
from test_representative_applications import applicants, apply, positions, review_application


def get(client, scenario, path, actor, **params):
    response = client.get(path, headers=scenario.auth(actor), params=params)
    assert response.status_code == 200, response.text
    assert response.headers["cache-control"] == "private, no-store"
    return response.json()


def notifications(client, scenario, actor, **params):
    return get(client, scenario, "/notifications", actor, **params)


def test_platform_aggregates_search_pagination_and_privacy(client, scenario):
    search = "Fixture %_" + uuid4().hex
    with SessionLocal.begin() as db:
        for name in ("own", "other"):
            school = db.get(School, scenario.schools[name])
            school.name = search + name
            school.is_active = name == "own"
    path = "/dashboard/platform"
    before = get(client, scenario, path, "owner")["totals"]
    with SessionLocal.begin() as db:
        club, activity, (revision,) = add_activity(db, scenario, Status.PENDING)
    first = get(client, scenario, path, "owner", q=search, limit=1)
    second = get(client, scenario, path, "owner", q=search, limit=1, after=first["next_cursor"])
    assert second["next_cursor"] is None
    totals = first["totals"]
    assert totals["active_schools"] + totals["inactive_schools"] == totals["schools"]
    assert totals == {**before, "clubs":before["clubs"]+1, "activities":before["activities"]+1,
                      "awaiting_review":before["awaiting_review"]+1}
    assert sorted(first["items"] + second["items"], key=lambda r:r["active"]) == [
        dict(name=search+"other", active=False, clubs=0, activities=0, teachers=1, students=0),
        dict(name=search+"own", active=True, clubs=1, activities=1, teachers=3, students=1),
    ]
    for forbidden in ["/activities/published", "/workspace/club-requests", "/notifications",
                      f"/clubs/{club}/activities/{activity}/revisions/{revision}",
                      f"/clubs/{club}/activities/{activity}/revisions/{revision}/attachments/{uuid4()}",
                      "/admin/impersonation/eligible-accounts"]:
        assert client.get(forbidden, headers=scenario.auth("owner")).status_code == 403
    for role in ("admin", "student", "teacher"):
        assert client.get(path, headers=scenario.auth(role)).status_code == 403
    assert client.get(path).status_code == 401


def test_current_publications_seek_past_fifty_and_keep_authorization(client, scenario):
    path = "/activities/published/page"
    assert get(client, scenario, path, "student") == {"items":[], "next_cursor":None}
    with SessionLocal.begin() as db:
        ids = [add_publication(db, scenario.years["active"], scenario.accounts["student"], str(n)).revision_id
               for n in range(54)]
        for year, actor in (("historical","student"), ("other","other_teacher")):
            add_publication(db, scenario.years[year], scenario.accounts[actor], year)
        add_publication(db, scenario.years["active"], scenario.accounts["student"], "purged",
                        published=False, purged=True)
    first = get(client, scenario, path, "student", limit=50)
    second = get(client, scenario, path, "student", limit=50, after=first["next_cursor"])
    combined = first["items"] + second["items"]
    assert {r["revision_id"] for r in combined} == set(map(str, ids))
    assert [r["activity_id"] for r in combined] == sorted((r["activity_id"] for r in combined), reverse=True)
    assert second["next_cursor"] is None
    assert client.get(path, params={"after":"invalid"}, headers=scenario.auth("student")).status_code == 422


def test_notification_reads_concurrency_and_revoked_membership(client, scenario):
    with SessionLocal.begin() as db:
        club, activity, revisions = add_activity(db, scenario, Status.PENDING, Status.PENDING)
    first = notifications(client, scenario, "teacher", limit=1)
    next_page = notifications(client, scenario, "teacher", limit=1, after=first["next_cursor"])
    assert next_page["next_cursor"] is None
    one, two = first["items"] + next_page["items"]
    assert one["event_key"] != two["event_key"] and one["read_at"] is None
    assert one["kind"] == "awaiting_review" and one["href"].startswith("/app/revision?club="+str(club))
    assert set(one) == {"event_key","kind","occurred_at","priority","decision","deadline","href","read_at"}
    count_path = "/notifications/unread-count"
    assert get(client, scenario, count_path, "teacher")["unread_count"] == 2
    assert notifications(client, scenario, "other_teacher")["items"] == []
    path = "/notifications/"+one["event_key"]+"/read"
    assert client.post(path, headers=scenario.auth("other_teacher")).status_code == 404
    gate = Barrier(2)

    def read(actor):
        gate.wait(timeout=5)
        return client.post(path, headers=scenario.auth(actor)).status_code

    with ThreadPoolExecutor(2) as pool:
        assert list(pool.map(read, ["teacher", "teacher_tab"])) == [204, 204]
    assert get(client, scenario, count_path, "teacher")["unread_count"] == 1
    assert [row["event_key"] for row in notifications(client, scenario, "teacher_tab")["items"]] == [two["event_key"]]
    for _ in range(2):
        response = client.post("/notifications/read-all", headers=scenario.auth("teacher"))
        assert response.status_code == 204 and response.headers["X-ClubOS-Unread-Count"] == "0"
    assert get(client, scenario, count_path, "teacher")["unread_count"] == 0
    assert notifications(client, scenario, "teacher_tab")["items"] == []
    with SessionLocal.begin() as db:
        assert db.scalar(select(func.count()).select_from(NotificationRead).where(
            NotificationRead.account_id == scenario.accounts["teacher"])) == 2
        db.execute(delete(ClubMembership).where(ClubMembership.club_id == club, ClubMembership.role == ClubRole.TEACHER_REP))
    assert notifications(client, scenario, "teacher")["items"] == []
    assert client.post(path, headers=scenario.auth("teacher")).status_code == 404
    assert client.get(f"/clubs/{club}/activities/{activity}/revisions/{revisions[0]}", headers=scenario.auth("teacher")).status_code == 404
    assert client.get("/notifications?after=broken", headers=scenario.auth("student")).status_code == 422


def test_closure_notification_transitions_and_reviews(client, scenario, designated):
    with SessionLocal.begin() as db:
        club, activity, (revision,) = add_activity(db, scenario, Status.PENDING)
        orphan, _, _ = add_activity(db, scenario, Status.PENDING)
        db.execute(delete(ClubMembership).where(ClubMembership.club_id == orphan, ClubMembership.role == ClubRole.TEACHER_REP))
    alerts_path = f"/academic-years/{scenario.years['active']}/pending-review-alerts"
    alerts = get(client, scenario, alerts_path, "admin", include_outside_window=True, attention_only=True)
    assert [(item["club_id"], item["completion_deadline_at"]) for item in alerts["items"]] == [(str(orphan), None)]
    assert client.get(alerts_path, headers=scenario.auth("teacher"), params={"include_outside_window":True}).status_code == 403
    assert [row["kind"] for row in notifications(client, scenario, "admin")["items"]] == ["unresolved_review"]
    window = scenario.request(client).json()
    assert [r["kind"] for r in notifications(client, scenario, "teacher")["items"]] == ["review_reminder"]
    assert {r["kind"] for r in notifications(client, scenario, "admin")["items"]} == {"closure_request","unresolved_review"}
    row, = notifications(client, scenario, "student")["items"]
    assert datetime.fromisoformat(row["deadline"]) == datetime.fromisoformat(window["completion_deadline_at"])
    assert client.post(f"/clubs/{club}/activities/{activity}/revisions/{revision}/review",
                       headers={**scenario.auth("teacher"), "Idempotency-Key":str(uuid4())},
                       json={"decision":"CHANGES_REQUESTED", "comments":"Private feedback"}).status_code == 201
    updates = notifications(client, scenario, "student")["items"]
    assert "Private feedback" not in str(updates)
    assert updates[-1]["kind"] == "activity_decision" and updates[-1]["decision"] == "CHANGES_REQUESTED"
    set_request_deadline(window["id"])
    assert "window_expired" in {r["kind"] for r in notifications(client, scenario, "admin")["items"]}
    assert run_finalization(scenario) == 1
    assert run_finalization(scenario) == 0
    assert [item["kind"] for item in notifications(client, scenario, "admin")["items"]] == ["window_expired"]
    assert [item["kind"] for item in notifications(client, scenario, "student")["items"]].count("deadline_rejection") == 1


def test_application_events(client, scenario, applicants, positions):
    club = positions["closed"]
    key = uuid4()
    response = apply(client, scenario, club, key=key)
    application = response.json()["id"]
    assert apply(client, scenario, club, key=key).status_code == 201
    assert [r["kind"] for r in notifications(client, scenario, "admin")["items"]] == ["application_pending"]
    assert review_application(client, scenario, club, application).status_code == 200
    decision, = [row for row in notifications(client, scenario, "student")["items"] if row["kind"] == "application_decision"]
    assert decision["decision"] == "SELECTED"
    assert notifications(client, scenario, "second_student")["items"] == []
    assert notifications(client, scenario, "admin")["items"] == []


def test_notifications_recheck_admin_assignment(client, scenario):
    with SessionLocal.begin() as db:
        db.execute(delete(SchoolAdmin).where(SchoolAdmin.account_id == scenario.accounts["admin"]))
    assert client.get("/notifications", headers=scenario.auth("admin")).status_code == 403


def test_impersonation_cannot_change_read_state(client, scenario):
    with SessionLocal.begin() as db:
        add_activity(db, scenario, Status.PENDING)
    item, = notifications(client, scenario, "teacher")["items"]
    assert start(client, scenario).status_code == 201
    for path in ("/notifications/read-all", "/notifications/"+item["event_key"]+"/read"):
        assert client.post(path, headers=scenario.auth("admin")).status_code == 403
    assert notifications(client, scenario, "teacher")["items"][0]["read_at"] is None


@pytest.mark.parametrize("decision", ["APPROVED", "REJECTED", "CHANGES_REQUESTED"])
def test_retried_activity_decision_has_one_private_notice(client, scenario, decision):
    with SessionLocal.begin() as db:
        club, activity, (revision,) = add_activity(db, scenario, Status.PENDING)
    payload = {"decision":decision, "comments":"Private activity review text"}
    headers = {**scenario.auth("teacher"), "Idempotency-Key":str(uuid4())}
    path = f"/clubs/{club}/activities/{activity}/revisions/{revision}"
    for _ in range(2):
        assert client.post(path+"/review", headers=headers, json=payload).status_code == 201
    item, = notifications(client, scenario, "student")["items"]
    assert item["decision"] == decision and item["kind"] == "activity_decision"
    assert item["href"] == f"/app/revision?club={club}&activity={activity}&revision={revision}"
    assert "Private activity review text" not in str(item)
    assert notifications(client, scenario, "other_teacher")["items"] == []
    assert client.get(path, headers=scenario.auth("student")).status_code == 200


def test_club_decisions_and_invitation_responses(client, scenario):
    data = dict(name="Fixture science club", category="Science", description="Fixture request",
                teacher_account_id=str(scenario.accounts["teacher"]))
    student_headers = {**scenario.auth("student"), "Idempotency-Key":str(uuid4())}
    club = client.post("/clubs", headers=student_headers, json=data).json()["id"]
    pending, = notifications(client, scenario, "admin")["items"]
    assert pending["kind"] == "club_request" and pending["href"] == "/app/clubs?club="+club
    invitation, = notifications(client, scenario, "teacher")["items"]
    assert invitation["kind"] == "teacher_invitation"
    assert notifications(client, scenario, "replacement")["items"] == []
    body = {"decision":"DECLINE", "membership_id":invitation["event_key"].split(".")[1]}
    for _ in range(2):
        assert client.post(f"/clubs/{club}/teacher-invitation", headers=scenario.auth("teacher"), json=body).status_code == 200
    response, = notifications(client, scenario, "student")["items"]
    assert response["decision"] == "TEACHER_INVITATION_DECLINED" and response["href"] == "/app/club?club="+club
    assert client.post("/notifications/read-all", headers=scenario.auth("student")).status_code == 204
    admin_headers = {**scenario.auth("admin"), "Idempotency-Key":str(uuid4())}
    try:
        for _ in range(2):
            assert client.post(f"/clubs/{club}/reviews", headers=admin_headers,
                               json={"decision":"CHANGES_REQUESTED","comments":"Private edits"}).status_code == 201
        items = notifications(client, scenario, "student")["items"]
        assert [(row["kind"], row["read_at"] is None) for row in items] == [("club_decision", True)]
        assert "Private edits" not in str(items)
        assert get(client, scenario, "/notifications/unread-count", "student") == {"unread_count":1}
    finally:
        with SessionLocal.begin() as db:
            db.execute(delete(ClubReview).where(ClubReview.admin_account_id == scenario.accounts["admin"]))


def test_replacing_publication_between_pages_never_repeats_activity(client, scenario):
    with SessionLocal.begin() as db:
        for number in range(3):
            add_publication(db, scenario.years["active"], scenario.accounts["student"], str(number))
    path = "/activities/published/page"
    first = get(client, scenario, path, "student", limit=1)
    shown, = first["items"]
    with SessionLocal.begin() as db:
        old = db.get(ActivityRevision, UUID(shown["revision_id"]))
        old.is_published = False
        db.flush()
        db.add(ActivityRevision(activity_id=old.activity_id, revision_number=2, activity_date=old.activity_date,
                                status=Status.APPROVED, is_published=True, title="Replacement", description="Replacement"))
    rest = get(client, scenario, path, "student", after=first["next_cursor"])
    assert len(rest["items"]) == 2
    assert shown["activity_id"] not in [row["activity_id"] for row in rest["items"]]


def test_opened_notification_is_scoped_to_its_record_and_preserves_tasks(client, scenario):
    with SessionLocal.begin() as db:
        club, activity, (revision,) = add_activity(db, scenario, Status.PENDING)
    detail = f"/clubs/{club}/activities/{activity}/revisions/{revision}"
    review = client.post(detail+"/review", headers=scenario.auth("teacher") | {"Idempotency-Key":str(uuid4())},
                         json={"decision":"CHANGES_REQUESTED", "comments":"Add a materials list."})
    review_id = UUID(review.json()["review_id"])
    item, = notifications(client, scenario, "student")["items"]
    receipt = f"/notifications/{item['event_key']}/read"
    student = scenario.auth("student")
    assert client.post(receipt, headers=student, params={"destination":"/app/clubs"}).status_code == 404
    assert len(notifications(client, scenario, "student")["items"]) == 1
    assert client.get(detail, headers=student).status_code == 200
    result = client.post(receipt, headers=student, params={"destination":item["href"]})
    assert result.status_code == 204 and result.headers["X-ClubOS-Unread-Count"] == "0"
    assert notifications(client, scenario, "student")["items"] == []
    approvals = get(client, scenario, "/workspace/approvals/activities", "student")
    assert approvals["CHANGES_REQUESTED"]["items"][0]["revision_id"] == str(revision)
    with SessionLocal() as db:
        assert db.get(ActivityReview, review_id).comments == "Add a materials list."
        assert db.get(ActivityRevision, revision).status == Status.CHANGES_REQUESTED
