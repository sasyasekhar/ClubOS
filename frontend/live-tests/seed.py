"""Create isolated fixtures exclusively in a disposable local browser-test database."""
import json
import os
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4

from app.config.database import SessionLocal
from app.config.settings import settings
from app.models import AcademicYear, AcademicYearClosureRequest, Activity, ActivityRevision, Account, Club, ClubMembership, School, SchoolAdmin
from app.models.enums import AcademicYearStatus, AccountType, ActivityRevisionStatus, ClubRole, ClubStatus, MembershipStatus
from app.security.password import hash_password


def seed():
    host = os.environ["DB_HOST"]
    if (os.environ.get("DB_NAME") != "clubos_browser_test" or settings.DB_NAME != "clubos_browser_test"
            or not (host in ("localhost", "127.0.0.1") or host.startswith("/private/tmp/clubos-db."))):
        raise ValueError("Use the isolated local clubos_browser_test database.")
    fixtures = {}
    with SessionLocal.begin() as db:
        for browser in ("chromium", "firefox", "webkit"):
            fixtures[browser] = seed_school(db, lifecycle=False)
            fixtures[browser]["without_membership"] = seed_school(db, lifecycle=False, represented=False)
            fixtures[browser]["lifecycle"] = seed_school(db, lifecycle=True)
    return fixtures


def seed_school(db, *, lifecycle, represented=True):
    ident = uuid4().hex[:12]
    secret = uuid4().hex
    school = School(name="Test school " + ident, school_code="CLB-" + ident)
    db.add(school)
    db.flush()
    year = AcademicYear(school_id=school.id, name="Current year", status=AcademicYearStatus.ACTIVE,
                        start_date=date(2026, 1, 1), end_date=date(2026, 12, 31))
    db.add(year)
    users = {}
    for label, role in (("student", AccountType.STUDENT), ("teacher", AccountType.TEACHER),
                        ("admin", AccountType.SCHOOL_ADMIN), ("owner", AccountType.PLATFORM_OWNER)):
        account = Account(school_id=None if label == "owner" else school.id, account_type=role, full_name="Test " + label,
                          username=label + ident, email=label + ident + "@example.invalid",
                          password_hash=hash_password(secret))
        db.add(account)
        users[label] = account
    db.flush()
    db.add(SchoolAdmin(school_id=school.id, account_id=users["admin"].id))
    club = Club(school_id=school.id, academic_year_id=year.id, created_by=users["student"].id,
                name="Test Nature Club", category="Science", status=ClubStatus.ACTIVE)
    db.add(club)
    db.flush()
    for label, role in (("student", ClubRole.STUDENT_REP), ("teacher", ClubRole.TEACHER_REP)):
        if label == "student" and not represented:
            continue
        db.add(ClubMembership(club_id=club.id, account_id=users[label].id, role=role,
                              status=MembershipStatus.ACTIVE, start_date=year.start_date))
    if lifecycle:
        requested = datetime.now(timezone.utc) - timedelta(days=8)
        designation = uuid4()
        school.closure_teacher_account_id, school.closure_teacher_designation_id = users["teacher"].id, designation
        db.add(AcademicYearClosureRequest(school_id=school.id, academic_year_id=year.id, teacher_account_id=users["teacher"].id,
               designation_id=designation, idempotency_key=uuid4(), status="PENDING", requested_at=requested,
               completion_deadline_at=requested + timedelta(days=7)))
        for index in range(54):
            activity = Activity(id=uuid4(), club_id=club.id, created_by=users["student"].id)
            db.add(activity)
            db.flush()
            db.add(ActivityRevision(activity_id=activity.id, revision_number=1, status=ActivityRevisionStatus.APPROVED,
                   is_published=True, title=f"Publication {index}", description="Public fixture",
                   activity_date=year.start_date))
    return {**{k:v.username for k,v in users.items()}, "club":str(club.id), "year":str(year.id),
            "school":school.name, "password":secret}


if __name__ == "__main__":
    print(json.dumps(seed()))
