"""Create isolated fixtures exclusively in a disposable local browser-test database."""
from hashlib import sha256
from io import BytesIO
import json
import os
from datetime import date, datetime, timedelta, timezone
from uuid import uuid4

from PIL import Image, ImageDraw
from sqlalchemy import select

from app.config.database import SessionLocal
from app.config.settings import settings
from app.models import AcademicYear, AcademicYearClosureRequest, Activity, ActivityAttachment, ActivityRevision, ActivityReview, Account, Club, ClubMembership, ImpersonationSession, School, SchoolAdmin
from app.models.enums import AcademicYearStatus, AccountType, ActivityRevisionStatus, ActivityReviewDecision, ClubRole, ClubStatus, ImpersonationStatus, MembershipStatus, ReviewMode
from app.security.password import hash_password
from app.services.activity_attachments import attachment_object_key
from app.services.storage import get_attachment_storage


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
            fixtures[browser]["redesign"] = seed_redesign(db)
            fixtures[browser]["identity_images"] = seed_redesign(db)
            fixtures[browser]["inbox"] = seed_redesign(db)
            fixtures[browser]["adaptive_empty"] = seed_school(db,lifecycle=False,with_club=False)
            fixtures[browser]["adaptive_short"] = seed_redesign(db,extra_clubs=2)
            fixtures[browser]["adaptive_many"] = seed_redesign(db,extra_clubs=22)
            fixtures[browser]["club_refinements"] = seed_club_refinements(db)
            fixtures[browser]["activity_preview"] = seed_activity_preview(db)
            fixtures[browser]["teacher_workspace"] = seed_teacher_workspace(db)
    return fixtures


def seed_school(db, *, lifecycle, represented=True, with_club=True):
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
    if not with_club:
        return {**{key:user.username for key,user in users.items()}, "school":school.name, "password":secret}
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


def seed_redesign(db, *, extra_clubs=0):
    data = seed_school(db, lifecycle=False)
    club = db.get(Club, data["club"])
    year = db.get(AcademicYear, club.academic_year_id)
    student, teacher = [db.scalars(select(Account).where(Account.username == data[role])).one() for role in ("student", "teacher")]
    student.full_name, teacher.full_name = "Avery Patel", "Morgan Reyes"
    school = db.get(School, club.school_id)
    school.name = "Cedar Grove School"
    year.name = "2026 Academic Year"
    club.name = "Nature Club"
    club.icon_key, club.colour_key = "leaf", "olive"
    club.description = "Explore the plants and wildlife on campus through fieldwork, citizen science and weekly garden projects."
    other = Club(school_id=school.id, academic_year_id=year.id, created_by=student.id,
                 name="Art Club", category="Creative arts", status=ClubStatus.ACTIVE, icon_key="palette", colour_key="terracotta")
    represented = Club(school_id=school.id, academic_year_id=year.id, created_by=student.id,
                       name="Robotics Club", category="Technology", status=ClubStatus.ACTIVE, icon_key="bot", colour_key="stone")
    db.add_all([other, represented])
    for index in range(extra_clubs):
        db.add(Club(school_id=school.id, academic_year_id=year.id, created_by=student.id,
                    name=f"Workshop Club {index+1:02}", category="Projects", status=ClubStatus.ACTIVE))
    db.flush()
    db.add(ClubMembership(club_id=represented.id, account_id=student.id, role=ClubRole.STUDENT_REP,
                          status=MembershipStatus.ACTIVE, start_date=year.start_date))
    ordinary = Account(school_id=school.id, account_type=AccountType.STUDENT, full_name="Jordan Lee",
                       username="ordinary" + student.username, email="ordinary" + student.email,
                       password_hash=student.password_hash)
    db.add(ordinary)
    data["ordinary"] = ordinary.username
    data["second_club"] = str(represented.id)

    def activity(target, title, description, day, state, notes=None):
        moment = datetime(2026, 11, day, 10, tzinfo=timezone.utc)
        record = Activity(club_id=target.id, created_by=student.id, created_at=moment)
        db.add(record)
        db.flush()
        revision = ActivityRevision(activity_id=record.id, revision_number=1,
                                    title=title, description=description, activity_date=moment.date(),
                                    submitted_at=moment, status=state, is_published=state == ActivityRevisionStatus.APPROVED)
        db.add(revision)
        db.flush()
        if notes is not None:
            db.add(ActivityReview(revision_id=revision.id, actor_account_id=teacher.id,
                                  decision=ActivityReviewDecision(state.value), review_mode=ReviewMode.DIRECT, comments=notes, reviewed_at=moment))
        return str(revision.id)
    approved, pending = ActivityRevisionStatus.APPROVED, ActivityRevisionStatus.PENDING
    activity(club, "Campus bird count", "Members counted 18 species on the east trail and shared the results with the local birding group.",
             13, approved, "Ready to share with the school.")
    activity(club, "Pond water survey", "We’ll record water temperature and clarity at three locations near the campus pond.", 28, pending)
    data["correction_revision"] = activity(club, "Garden habitat map", "Survey teams will map pollinator habitats around the school garden.",
             24, ActivityRevisionStatus.CHANGES_REQUESTED, "Add a legend and identify which areas students can access.")
    activity(club, "After-hours wildlife walk", "A guided walk to listen for nocturnal wildlife around the sports fields.",
             20, ActivityRevisionStatus.REJECTED, "Campus access ends before the proposed start time.")
    for day, title in [(9,"Community compost workshop"), (7,"Native seed exchange"), (5,"Campus tree inventory"), (3,"Trail maintenance")]:
        activity(club, title, "Club members recorded their observations and shared the results at our weekly meeting.", day, approved)
    activity(other, "Printmaking workshop", "Students carved and printed lino blocks inspired by the school garden.", 29, approved)
    activity(other, "Student gallery opening", "The club exhibited twelve pieces selected by its members.", 15, approved)
    return data


def seed_club_refinements(db):
    data = seed_redesign(db)
    current = db.scalar(select(ActivityRevision).join(Activity).where(
        Activity.club_id == data["club"], ActivityRevision.title == "Campus bird count",
    ))
    current.revision_number = 2
    db.flush()
    db.add(ActivityRevision(activity_id=current.activity_id, revision_number=1,
                            title="Earlier bird count", description="Notes from the first survey.",
                            activity_date=current.activity_date, superseded_at=datetime.now(timezone.utc) - timedelta(days=5),
                            status=ActivityRevisionStatus.APPROVED))
    return data


def seed_activity_preview(db):
    data = seed_redesign(db)
    current = db.scalar(select(ActivityRevision).join(Activity).where(
        Activity.club_id == data["club"], ActivityRevision.title == "Campus bird count",
    ))
    revision = ActivityRevision(activity_id=current.activity_id, revision_number=2,
                                title="Campus bird count update",
                                description="Added the north garden observations and revised the survey date.",
                                activity_date=current.activity_date + timedelta(days=2),
                                submitted_at=datetime.now(timezone.utc), status=ActivityRevisionStatus.PENDING)
    db.add(revision)
    db.flush()
    storage = get_attachment_storage()
    picture = Image.new("RGB", (720, 420), "#e2eddf")
    drawing = ImageDraw.Draw(picture)
    drawing.rectangle((40, 40, 680, 380), outline="#326340", width=4)
    drawing.text((80, 90), "Cedar Grove School – Field observations", fill="#326340")
    drawing.line([(80, 305), (210, 258), (340, 290), (470, 210), (610, 155)], fill="#326340", width=6)
    for target, name, image_format, media_type in [
        (revision, "field-observations.png", "PNG", "image/png"),
        (revision, "survey-notes.pdf", "PDF", "application/pdf"),
        (current, "published-observations.png", "PNG", "image/png"),
    ]:
        buffer = BytesIO()
        if image_format == "PDF":
            picture.save(buffer, format="PDF", save_all=True, append_images=[picture])
        else:
            picture.save(buffer, format=image_format)
        content = buffer.getvalue()
        attachment_id = uuid4()
        key = attachment_object_key(target.id, attachment_id)
        storage.put(key, content, media_type)
        db.add(ActivityAttachment(id=attachment_id, revision_id=target.id, storage_key=key, file_name=name,
                                  file_type=media_type, idempotency_key=uuid4(), size_bytes=len(content),
                                  content_sha256=sha256(content).hexdigest(), scan_passed_at=datetime.now(timezone.utc)))
    return data


def seed_teacher_workspace(db):
    data = seed_activity_preview(db)
    club = db.get(Club, data["club"])
    student, teacher, admin = (
        db.scalars(select(Account).where(Account.username == data[key])).one()
        for key in ("student", "teacher", "admin")
    )
    corrected = db.get(ActivityRevision, data["correction_revision"])
    date_of_review = datetime(2026, 12, 3, 11, tzinfo=timezone.utc)
    db.add(ActivityRevision(
        activity_id=corrected.activity_id, revision_number=2, status=ActivityRevisionStatus.PENDING,
        title=corrected.title, description="The updated map includes a legend and accessible paths.",
        activity_date=corrected.activity_date, submitted_at=date_of_review,
    ))
    impersonation = ImpersonationSession(admin_account_id=admin.id, target_account_id=teacher.id,
                                         status=ImpersonationStatus.ENDED, reason="Synthetic coverage for review history")
    db.add(impersonation)
    db.flush()
    for i in range(10):
        activity = Activity(club_id=club.id, created_by=student.id)
        db.add(activity)
        db.flush()
        revision = ActivityRevision(activity_id=activity.id, revision_number=1, status=ActivityRevisionStatus.APPROVED,
                                    title=f"Garden journal {i+1}", description="The team shared field notes.",
                                    activity_date=date(2026, 11, 3+i), is_published=True)
        db.add(revision)
        db.flush()
        db.add(ActivityReview(
            revision_id=revision.id, actor_account_id=admin.id if i==9 else teacher.id,
            review_mode=ReviewMode.IMPERSONATION if i==9 else ReviewMode.DIRECT,
            represented_account_id=teacher.id if i==9 else None, impersonation_session_id=impersonation.id if i==9 else None,
            decision=ActivityReviewDecision.APPROVED, reviewed_at=date_of_review-timedelta(hours=10-i),
            comments="Thanks for recording the observations.",
        ))
    for name in ("Photography Club", "Library Club"):
        invitation = Club(school_id=club.school_id, academic_year_id=club.academic_year_id, name=name, category="Creative arts",
                          description="Students share their work and plan a school exhibition.", created_by=student.id,
                          status=ClubStatus.PENDING, icon_key="palette", colour_key="terracotta")
        db.add(invitation)
        db.flush()
        db.add(ClubMembership(club_id=invitation.id, account_id=teacher.id,
                              role=ClubRole.TEACHER_REP, status=MembershipStatus.PENDING, start_date=date(2026, 12, 3)))
    return data


if __name__ == "__main__":
    print(json.dumps(seed()))
