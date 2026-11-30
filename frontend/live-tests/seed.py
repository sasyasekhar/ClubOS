"""Create isolated fixtures exclusively in a disposable local browser-test database."""
import json
import os
from datetime import date
from uuid import uuid4

from app.config.database import SessionLocal
from app.config.settings import settings
from app.models import AcademicYear, Account, Club, ClubMembership, School, SchoolAdmin
from app.models.enums import AcademicYearStatus, AccountType, ClubRole, ClubStatus, MembershipStatus
from app.security.password import hash_password


def seed():
    host = os.environ["DB_HOST"]
    if (os.environ.get("DB_NAME") != "clubos_browser_test" or settings.DB_NAME != "clubos_browser_test"
            or not (host in ("localhost", "127.0.0.1") or host.startswith("/private/tmp/clubos-db."))):
        raise ValueError("Use the isolated local clubos_browser_test database.")
    fixtures = {}
    with SessionLocal.begin() as db:
        for browser in ("chromium", "firefox", "webkit"):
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
                                ("admin", AccountType.SCHOOL_ADMIN)):
                account = Account(school_id=school.id, account_type=role, full_name="Test " + label,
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
                db.add(ClubMembership(club_id=club.id, account_id=users[label].id, role=role,
                                      status=MembershipStatus.ACTIVE, start_date=year.start_date))
            fixtures[browser] = {**{k:v.username for k,v in users.items()}, "club":str(club.id), "password":secret}
    return fixtures


if __name__ == "__main__":
    print(json.dumps(seed()))
