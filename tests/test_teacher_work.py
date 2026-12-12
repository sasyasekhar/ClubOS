from datetime import datetime, timedelta, timezone
from uuid import uuid4

from app.config.database import SessionLocal
from app.models import ActivityReview, ActivityRevision, Club, ClubMembership
from app.models.enums import (
    ActivityReviewDecision, ActivityRevisionStatus as Status, ClubRole, ClubStatus, MembershipStatus, ReviewMode,
)
from test_academic_year_closure_workflow import START, add_activity, client, scenario
from test_admin_impersonation import clean_impersonation_history, start


def test_pending_teacher_scope_classification_context_and_cursor(client, scenario):
    with SessionLocal.begin() as db:
        _, first, _ = add_activity(db, scenario, Status.PENDING)
        _, replacement, _ = add_activity(db, scenario, Status.APPROVED, Status.PENDING)
        club, both, (published, correction, pending) = add_activity(
            db, scenario, Status.APPROVED, Status.CHANGES_REQUESTED, Status.PENDING,
        )
        _, resubmission, _ = add_activity(db, scenario, Status.CHANGES_REQUESTED, Status.PENDING)
        db.add(ActivityReview(revision_id=correction, actor_account_id=scenario.accounts["teacher"],
                             decision=ActivityReviewDecision.CHANGES_REQUESTED, review_mode=ReviewMode.DIRECT,
                             comments="Include the dates."))
        for _ in range(7):
            add_activity(db, scenario, Status.PENDING)
    path = "/workspace/teacher-activities"
    auth = scenario.auth("teacher")
    result = client.get(path, headers=auth)
    assert result.status_code == 200, result.text
    work = result.json()
    assert work["pending_count"] == 11
    assert len(work["pending"]["items"]) == 10
    page = client.get(path, headers=auth, params={"pending_after": work["pending"]["next_cursor"]}).json()
    assert page["pending_count"] == 11
    assert page["pending"]["next_cursor"] is None
    rows = {r["activity_id"]: r for r in work["pending"]["items"] + page["pending"]["items"]}
    assert len(rows) == 11
    assert rows[str(first)]["current_publication_id"] is None and not rows[str(first)]["is_resubmission"]
    assert rows[str(replacement)]["current_publication_id"] and not rows[str(replacement)]["is_resubmission"]
    assert rows[str(resubmission)]["current_publication_id"] is None and rows[str(resubmission)]["is_resubmission"]
    assert rows[str(both)]["current_publication_id"] == str(published) and rows[str(both)]["is_resubmission"]
    revision = f"/clubs/{club}/activities/{both}/revisions/{pending}"
    detail = client.get(revision, headers=auth)
    assert detail.status_code == 200, detail.text
    assert detail.json()["previous_feedback"] == "Include the dates."
    assert detail.json()["student_representative"] == "student"
    for actor in ("other_teacher", "replacement"):
        assert client.get(path, headers=scenario.auth(actor)).json()["pending_count"] == 0
        assert client.get(revision, headers=scenario.auth(actor)).status_code == 404
    assert client.get(path, headers=scenario.auth("student")).status_code == 403


def test_teacher_history_newest_first_with_actual_impersonation_attribution(client, scenario, clean_impersonation_history):
    with SessionLocal.begin() as db:
        club, activity, (pending,) = add_activity(db, scenario, Status.PENDING)
        _, _, (old,) = add_activity(db, scenario, Status.REJECTED)
        now = datetime.now(timezone.utc) - timedelta(days=1)
        db.get(ActivityRevision, old).title = None
        for _ in range(11):
            db.add(ActivityReview(revision_id=old, actor_account_id=scenario.accounts["teacher"],
                                 decision=ActivityReviewDecision.REJECTED, review_mode=ReviewMode.DIRECT,
                                 comments="Earlier decision", reviewed_at=now))
    represented = start(client, scenario)
    assert represented.status_code == 201, represented.text
    session_id = represented.json()["impersonation_session_id"]
    root = "/admin/impersonation"
    admin = scenario.auth("admin")
    assert client.get(root+"/teacher-activities", headers=admin).json()["pending_count"] == 1
    assert client.get("/workspace/teacher-invitations", headers=admin).status_code == 403
    review = client.post(f"{root}/clubs/{club}/activities/{activity}/revisions/{pending}/review",
                         headers={**admin, "Idempotency-Key": str(uuid4())},
                         json={"decision": "APPROVED", "impersonation_session_id": session_id})
    assert review.status_code == 201, review.text
    path, auth = "/workspace/teacher-activities", scenario.auth("teacher")
    data = client.get(path, headers=auth).json()
    assert data["pending_count"] == 0
    history = data["history"]
    assert len(history["items"]) == 10
    first = history["items"][0]
    assert first["review_id"] == review.json()["review_id"]
    assert first["review_mode"] == "IMPERSONATION"
    assert "actor_account_id" not in first
    assert history["items"][1]["review_mode"] == "DIRECT"
    assert history["items"][1]["title"] is None
    rest = client.get(path, headers=auth, params=history["next_cursor"]).json()["history"]
    assert len(rest["items"]) == 2 and rest["next_cursor"] is None
    records = history["items"] + rest["items"]
    keys = [(r["reviewed_at"], r["review_id"]) for r in records]
    assert keys == sorted(set(keys), reverse=True)


def test_teacher_invitation_details_are_scoped_and_keep_membership_id(client, scenario):
    with SessionLocal.begin() as db:
        club = Club(school_id=scenario.schools["own"], academic_year_id=scenario.years["active"],
                    name="Photo Club", category="Art", description="Learn photography.", status=ClubStatus.PENDING,
                    created_by=scenario.accounts["student"])
        db.add(club)
        db.flush()
        invite = ClubMembership(club_id=club.id, account_id=scenario.accounts["teacher"], role=ClubRole.TEACHER_REP,
                                status=MembershipStatus.PENDING, start_date=START)
        db.add(invite)
        db.flush()
        club_id, membership = str(club.id), str(invite.id)
    url = "/workspace/teacher-invitations"
    auth = scenario.auth("teacher")
    result = client.get(url, headers=auth)
    assert result.status_code == 200, result.text
    assert {key: result.json()["items"][0][key] for key in ("membership_id", "description", "student_name")} == {
        "membership_id": membership, "description": "Learn photography.", "student_name": "student",
    }
    for actor in ("other_teacher","replacement"):
        assert client.get(url, headers=scenario.auth(actor)).json()["items"] == []
    assert client.post(f"/clubs/{club_id}/teacher-invitation", headers=auth,
                       json={"decision":"DECLINE","membership_id":membership}).status_code == 200
    assert client.get(url, headers=auth).json()["items"] == []
