"""Aggregate-only reads for the platform overview."""
from uuid import UUID

from sqlalchemy import func, select, true
from sqlalchemy.orm import Session

from app.models import Account, Activity, ActivityRevision, Club, School
from app.models.enums import AccountType, ActivityRevisionStatus


def platform_overview(db: Session, search: str, after: UUID | None, limit: int):
    student_count = func.count().filter(Account.account_type == AccountType.STUDENT)
    teacher_count = func.count().filter(Account.account_type == AccountType.TEACHER)
    school_totals = select(
        func.count(School.id).label("schools"),
        func.count().filter(School.is_active).label("active_schools"),
        func.count().filter(~School.is_active).label("inactive_schools"),
    ).subquery()
    people_totals = select(student_count.label("students"), teacher_count.label("teachers")).subquery()
    revision_totals = select(
        func.count().filter(ActivityRevision.is_published).label("published"),
        func.count().filter(ActivityRevision.status == ActivityRevisionStatus.PENDING).label("awaiting_review"),
    ).subquery()
    totals = db.execute(
        select(
            *school_totals.c, *people_totals.c, *revision_totals.c,
            select(func.count(Club.id)).scalar_subquery().label("clubs"),
            select(func.count(Activity.id)).scalar_subquery().label("activities"),
        ).select_from(school_totals.join(people_totals, true()).join(revision_totals, true()))
    ).mappings().one()

    schools = select(School.id, School.name, School.is_active)
    if search := search.strip():
        schools = schools.where(School.name.icontains(search, autoescape=True))
    if after:
        schools = schools.where(School.id > after)
    rows = db.execute(schools.order_by(School.id).limit(limit + 1)).all()
    page = rows[:limit]
    school_ids = [row.id for row in page]
    people = {
        school_id: (students, teachers)
        for school_id, students, teachers in db.execute(
            select(Account.school_id, student_count, teacher_count)
            .where(Account.school_id.in_(school_ids)).group_by(Account.school_id)
        )
    }
    clubs = dict(db.execute(
        select(Club.school_id, func.count(Club.id)).where(Club.school_id.in_(school_ids)).group_by(Club.school_id)
    ).all())
    activities = dict(db.execute(
        select(Club.school_id, func.count(Activity.id)).join(Activity, Activity.club_id == Club.id)
        .where(Club.school_id.in_(school_ids)).group_by(Club.school_id)
    ).all())

    items = []
    for school in page:
        students, teachers = people.get(school.id, (0, 0))
        items.append({
            "name": school.name,
            "active": school.is_active,
            "students": students,
            "teachers": teachers,
            "clubs": clubs.get(school.id, 0),
            "activities": activities.get(school.id, 0),
        })
    return {"totals": dict(totals), "items": items, "next_cursor": page[-1].id if len(rows) > limit else None}
