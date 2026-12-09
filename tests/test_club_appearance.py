from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from sqlalchemy import func, select, update

from app.config.database import SessionLocal
from app.models import AuditLog, Club, ClubMembership
from app.models.enums import AcademicYearStatus, ClubRole, ClubStatus, MembershipStatus
from test_academic_year_closure_workflow import add_activity, client, designated, scenario, set_request_deadline
from test_academic_year_history import add_archived_year
from test_admin_impersonation import clean_impersonation_history, start


APPEARANCE = {"icon_key": "sprout", "colour_key": "olive"}


def keyed(scenario, role="student", key=None):
    return {**scenario.auth(role), "Idempotency-Key": str(key or uuid4())}


def test_registration_defaults_and_validated_appearance(client, scenario):
    payload = {"name":"Garden Club","category":"Environment",
               "teacher_account_id":str(scenario.accounts["teacher"])}
    for appearance in (None, APPEARANCE):
        headers = keyed(scenario)
        body = {**payload, "appearance":appearance}
        result = client.post("/clubs", json=body, headers=headers)
        assert result.status_code == 201, result.text
        assert client.post("/clubs",json=body,headers=headers).json() == result.json()
        path = "/workspace/clubs/"+result.json()["id"]+"/details"
        details = client.get(path,headers=scenario.auth("student")).json()
        expected = appearance or {"icon_key":"users-round", "colour_key":"forest"}
        assert {key:details[key] for key in expected} == expected
    for key in APPEARANCE:
        result = client.post("/clubs",json={**payload,"appearance":{**APPEARANCE,key:"invalid"}},headers=keyed(scenario))
        assert result.status_code == 422


def test_appearance_update_replays_and_records_one_audit(client, scenario):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario)
    base = f"/clubs/{club}/appearance"
    key = uuid4()
    for field in APPEARANCE:
        assert client.put(base,headers=keyed(scenario),json={**APPEARANCE,field:"<svg/>"}).status_code == 422
    for actor in ("teacher","admin","other_teacher","owner"):
        assert client.put(base,headers=keyed(scenario,actor),json=APPEARANCE).status_code == 403

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(lambda _:client.put(base,headers=keyed(scenario,key=key),json=APPEARANCE),range(2)))
    assert all(res.status_code == 200 and res.json() == APPEARANCE for res in results)
    assert client.put(base,headers=keyed(scenario,key=key),json={**APPEARANCE,"colour_key":"gold"}).status_code == 409
    result = client.get("/workspace/school-clubs",headers=scenario.auth("student")).json()["items"][0]
    assert {field:result[field] for field in APPEARANCE} == APPEARANCE
    with SessionLocal.begin() as db:
        assert db.scalar(select(func.count()).select_from(AuditLog).where(
            AuditLog.action == "CLUB_APPEARANCE_UPDATED",AuditLog.entity_id == str(club))) == 1
        db.execute(update(ClubMembership).where(ClubMembership.club_id == club,ClubMembership.role == ClubRole.STUDENT_REP)
                   .values(status=MembershipStatus.ENDED,end_date=func.current_date()))
    assert client.put(base,headers=keyed(scenario),json=APPEARANCE).status_code == 403


@pytest.mark.parametrize("status", [AcademicYearStatus.CLOSED, AcademicYearStatus.ARCHIVED])
def test_appearance_write_leaves_historical_club_untouched(client, scenario, status):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario)
        year = add_archived_year(db, scenario.schools["own"]) if status == AcademicYearStatus.ARCHIVED else scenario.years["historical"]
        db.get(Club,club).academic_year_id = year
    assert client.put(f"/clubs/{club}/appearance",headers=keyed(scenario),json=APPEARANCE).status_code == 409
    with SessionLocal() as db:
        row = db.get(Club,club)
        assert (row.icon_key,row.colour_key) == ("users-round","forest")



def test_appearance_respects_school_isolation_and_expired_deadline(client, scenario, designated):
    with SessionLocal.begin() as db:
        own, _, _ = add_activity(db, scenario)
        other = Club(school_id=scenario.schools["other"], academic_year_id=scenario.years["other"],
                     created_by=scenario.accounts["other_teacher"], name="Other club", category="Other",
                     status=ClubStatus.ACTIVE)
        db.add(other)
        db.flush()
        other_id = other.id
    assert client.put(f"/clubs/{other_id}/appearance",headers=keyed(scenario),json=APPEARANCE).status_code == 404
    deadline = scenario.request(client)
    assert deadline.status_code == 201, deadline.text
    set_request_deadline(deadline.json()["id"])
    result = client.put(f"/clubs/{own}/appearance",headers=keyed(scenario),json=APPEARANCE)
    assert result.status_code == 409
    assert result.json()["detail"]["code"] == "ACADEMIC_YEAR_COMPLETION_WINDOW_ENDED"



def test_represented_student_cannot_update_appearance_in_impersonation(client, scenario):
    with SessionLocal.begin() as db:
        club, _, _ = add_activity(db, scenario)
    result = start(client, scenario, target="student")
    assert result.status_code == 201, result.text
    result = client.put(f"/clubs/{club}/appearance",headers=keyed(scenario,"admin"),json=APPEARANCE)
    assert result.status_code == 403
