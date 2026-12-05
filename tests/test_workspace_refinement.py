from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, func, select

from app.config.database import SessionLocal
from app.models import (
    Account, AccountDeletion, ActivityRevision, AuditLog, AuthSession, Club, ClubMembership,
    RepresentativeApplication, TeacherAssistance,
)
from app.models.enums import ActivityRevisionStatus as Status, ClubRole, MembershipStatus
from app.security.password import hash_password, verify_password
from test_academic_year_closure_workflow import add_activity, client, scenario, designated
from test_admin_impersonation import clean_impersonation_history, start
from test_representative_applications import applicants, apply, review_application

PASSWORD = "Synthetic-password-4821"


def headers(scenario, actor="student", key=None):
    return {**scenario.auth(actor), "Idempotency-Key": str(key or uuid4())}


@pytest.fixture(autouse=True)
def clean_new_records(scenario):
    with SessionLocal.begin() as db:
        for account in db.scalars(select(Account).where(Account.id.in_(scenario.accounts.values()))):
            account.password_hash = hash_password(PASSWORD)
    yield
    with SessionLocal.begin() as db:
        db.execute(delete(TeacherAssistance).where(TeacherAssistance.club_id.in_(
            select(Club.id).where(Club.school_id.in_(scenario.schools.values())))))
        db.execute(delete(AccountDeletion).where(AccountDeletion.account_id.in_(scenario.accounts.values())))
        db.execute(delete(RepresentativeApplication).where(RepresentativeApplication.school_id.in_(scenario.schools.values())))


def new_club(client, scenario):
    response = client.post("/clubs", headers=headers(scenario), json={
        "name":"Workshop Club", "category":"Science", "request_teacher":True})
    assert response.status_code == 201, response.text
    return response.json()["id"]


def test_school_summary_and_discovery_keep_drafts_private(client, scenario):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario, Status.DRAFT, Status.PENDING)
    summary = client.get("/workspace/summary", headers=scenario.auth("admin"))
    assert summary.status_code == 200
    assert summary.json()["totals"]["active_clubs"] == 1
    assert summary.json()["totals"]["pending_reviews"] == 1
    assert client.get("/workspace/summary", headers=scenario.auth("other_admin")).json()["totals"]["active_clubs"] == 0
    own = client.get("/workspace/school-clubs", headers=scenario.auth("student")).json()["items"]
    assert own[0]["activity_count"] == 1
    with SessionLocal.begin() as db:
        db.execute(delete(ClubMembership).where(ClubMembership.club_id == club, ClubMembership.role == ClubRole.STUDENT_REP))
    unrelated = client.get("/workspace/school-clubs", headers=scenario.auth("student")).json()["items"]
    assert unrelated[0]["activity_count"] == 0
    assert "description" not in unrelated[0]
    assert client.get("/workspace/summary", headers=scenario.auth("owner")).status_code == 403


def test_initial_teacher_directory_is_bounded_and_scoped(client, scenario):
    response = client.get("/workspace/teacher-options", headers=scenario.auth("student"))
    assert response.status_code == 200
    assert {row["id"] for row in response.json()["items"]} == {str(scenario.accounts[key]) for key in ("teacher", "replacement")}
    assert all(set(row) == {"id", "full_name"} for row in response.json()["items"])


@pytest.mark.parametrize("decision", ["ACCEPT", "DECLINE"])
def test_teacher_assistance_invitation_acceptance_and_replay(client, scenario, decision):
    club = new_club(client, scenario)
    listing = client.get("/workspace/teacher-assistance", headers=scenario.auth("admin")).json()
    request = listing["items"][0]
    assert client.get("/workspace/teacher-assistance", headers=scenario.auth("other_admin")).json()["items"] == []
    path = f"/clubs/{club}/teacher-assistance/{request['id']}"
    key = uuid4()
    payload = {"teacher_account_id":str(scenario.accounts["teacher"])}
    for _ in range(2):
        result = client.post(path, headers=headers(scenario,"admin",key), json=payload)
        assert result.status_code == 200, result.text
        assert result.json()["status"] == "INVITED"
    assert client.post(path, headers=headers(scenario,"other_admin"), json=payload).status_code == 404
    assert client.post(path, headers=headers(scenario,"admin"), json=payload).status_code == 409
    invitation = client.get("/clubs/teacher-invitations", headers=scenario.auth("teacher")).json()[0]
    result = client.post(f"/clubs/{club}/teacher-invitation", headers=headers(scenario,"teacher"),
                         json={"membership_id":invitation["membership_id"],"decision":decision})
    assert result.status_code == 200, result.text
    with SessionLocal() as db:
        assistance = db.get(TeacherAssistance, UUID(request["id"]))
        assert assistance.status == ("RESOLVED" if decision == "ACCEPT" else "DECLINED")
        assert db.scalar(select(func.count()).select_from(ClubMembership).where(ClubMembership.club_id == UUID(club))) == 1


def test_assistance_decline_and_duplicate_request(client, scenario):
    club = new_club(client, scenario)
    assert client.post(f"/clubs/{club}/teacher-assistance",headers=headers(scenario)).status_code == 409
    request = client.get("/workspace/teacher-assistance",headers=scenario.auth("admin")).json()["items"][0]
    response = client.post(f"/clubs/{club}/teacher-assistance/{request['id']}",headers=headers(scenario,"admin"),json={"decline":True})
    assert response.status_code == 200
    assert client.post(f"/clubs/{club}/teacher-assistance",headers=headers(scenario)).status_code == 201


def test_autosave_incomplete_draft_retries_concurrency_and_submission(client, scenario):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario, Status.APPROVED)
    key = uuid4()
    create_path = f"/clubs/{club}/activity-drafts"
    first = client.post(create_path, headers=headers(scenario,key=key), json={"title":"A"})
    assert first.status_code == 201, first.text
    assert client.post(create_path, headers=headers(scenario,key=key),json={"title":"A"}).json() == first.json()
    data = first.json()
    base = f"/clubs/{club}/activities/{data['activity_id']}/revisions/{data['revision_id']}"
    assert client.post(base+"/submit",headers=headers(scenario)).status_code == 422
    payload = {"title":"Garden log", "description":"Field notes", "activity_date":"2026-12-05", "expected_version":0}
    key = uuid4()
    saved = client.put(base+"/autosave", headers=headers(scenario,key=key), json=payload)
    assert saved.status_code == 200, saved.text
    assert saved.json()["edit_version"] == 1
    assert client.put(base+"/autosave",headers=headers(scenario,key=key),json=payload).status_code == 200
    assert client.put(base+"/autosave",headers=headers(scenario),json={**payload,"title":"Stale"}).status_code == 409
    assert client.put(base+"/autosave",headers=headers(scenario,"other_teacher"),json=payload).status_code == 403
    assert client.post(base+"/submit",headers=headers(scenario)).status_code == 200


@pytest.mark.parametrize("actor",["student","teacher"])
def test_password_change_requires_password_and_revokes_sessions(client, scenario, actor):
    assert client.post("/account/password",headers=scenario.auth(actor),
        json={"current_password":"wrong","new_password":"Replacement-secret-772"}).status_code == 403
    response = client.post("/account/password",headers=scenario.auth(actor),
        json={"current_password":PASSWORD,"new_password":"Replacement-secret-772"})
    assert response.status_code == 204, response.text
    with SessionLocal() as db:
        assert verify_password("Replacement-secret-772",db.get(Account,scenario.accounts[actor]).password_hash)
        assert all(session.revoked_at for session in db.scalars(select(AuthSession).where(AuthSession.account_id == scenario.accounts[actor])))
    assert client.get("/auth/me",headers=scenario.auth(actor)).status_code == 401


@pytest.mark.parametrize("actor",["admin","owner"])
def test_deletion_requires_administrative_succession(client, scenario, actor):
    response = client.post("/account/deletion",headers=headers(scenario,actor),json={"password":PASSWORD,"confirm":True})
    assert response.status_code == 409
    with SessionLocal() as db:
        assert db.get(Account,scenario.accounts[actor]).is_active


@pytest.mark.parametrize("actor",["student","teacher"])
def test_deactivation_ends_current_memberships_and_preserves_records(client, scenario, actor):
    with SessionLocal.begin() as db:
        club, activity, revisions = add_activity(db,scenario,Status.PENDING,Status.APPROVED)
    assert client.post("/account/deletion",headers=headers(scenario,actor),
        json={"password":"wrong","confirm":True}).status_code == 403
    response = client.post("/account/deletion",headers=headers(scenario,actor),json={"password":PASSWORD,"confirm":True})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "DEACTIVATED_ERASURE_PENDING"
    assert client.get("/auth/me",headers=scenario.auth(actor)).status_code == 401
    with SessionLocal() as db:
        assert not db.get(Account,scenario.accounts[actor]).is_active
        assert len(db.scalars(select(ActivityRevision).where(ActivityRevision.id.in_(revisions))).all()) == 2
        assert all(row.status == MembershipStatus.ENDED for row in db.scalars(select(ClubMembership).where(
            ClubMembership.club_id == club,ClubMembership.account_id == scenario.accounts[actor])))
    accounts = client.get("/admin/impersonation/eligible-accounts",headers=scenario.auth("admin"),params={"q":actor}).json()["items"]
    assert str(scenario.accounts[actor]) not in [row["account_id"] for row in accounts]
    notices = client.get("/notifications",headers=scenario.auth("admin")).json()["items"]
    assert any(row["kind"] == "representative_vacancy" for row in notices)


def test_impersonation_cannot_change_or_delete_target_and_logout_terminates(client, scenario, clean_impersonation_history):
    response = start(client,scenario)
    assert response.status_code == 201, response.text
    for path, payload in (("/account/password",{"current_password":PASSWORD,"new_password":"Replacement-secret-772"}),
                          ("/account/deletion",{"password":PASSWORD,"confirm":True})):
        assert client.post(path,headers=headers(scenario,"admin"),json=payload).status_code == 403
    assert client.post("/auth/logout",headers=scenario.auth("admin")).status_code == 204
    assert client.get("/admin/impersonation/current",headers=scenario.auth("admin")).status_code == 401
    with SessionLocal() as db:
        actions = set(db.scalars(select(AuditLog.action).where(AuditLog.actor_account_id == scenario.accounts["admin"])))
        assert {"IMPERSONATION_ENDED","ACCOUNT_LOGGED_OUT"} <= actions


def test_current_vacancy_requires_admin_selection_after_deactivation(client, scenario, applicants):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario, Status.APPROVED)
    assert client.post("/account/deletion",headers=headers(scenario),
        json={"password":PASSWORD,"confirm":True}).status_code == 200
    positions = client.get("/clubs/available-representative-positions",headers=scenario.auth("second_student")).json()
    assert str(club) in [row["club_id"] for row in positions["items"]]
    submitted = apply(client,scenario,club,actor="second_student")
    assert submitted.status_code == 201, submitted.text
    def membership_status():
        with SessionLocal() as db:
            return db.scalar(select(ClubMembership.status).where(ClubMembership.club_id == club,
                ClubMembership.account_id == scenario.accounts["second_student"]))
    assert membership_status() is None
    selected = review_application(client,scenario,club,submitted.json()["id"])
    assert selected.status_code == 200, selected.text
    assert membership_status() == MembershipStatus.ACTIVE
