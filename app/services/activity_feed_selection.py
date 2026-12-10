"""Select one visible revision before counting or paginating activities."""
from sqlalchemy import case, or_, select
from sqlalchemy.orm import aliased

from app.models import Activity, ActivityRevision


def current_publication_id():
    revision = aliased(ActivityRevision)
    return select(revision.id).where(
        revision.activity_id == Activity.id, revision.is_published,
    ).correlate(Activity).scalar_subquery()


def visible_revision_id(can_see_pending, can_see_working, *, include_unpublished_history=False):
    revision = aliased(ActivityRevision)
    submitted = aliased(ActivityRevision)
    latest_submitted = select(submitted.id).where(
        submitted.activity_id == Activity.id, submitted.status != "DRAFT",
    ).correlate(Activity).order_by(submitted.revision_number.desc()).limit(1).scalar_subquery()
    pending = can_see_pending & (revision.status == "PENDING")
    changes = can_see_working & (revision.status == "CHANGES_REQUESTED") & (revision.id == latest_submitted)
    draft = can_see_working & (revision.status == "DRAFT")
    eligible = [pending, changes, revision.is_published, draft]
    if include_unpublished_history:
        eligible.append(can_see_working & (revision.status != "PENDING"))
    priority = case((pending, 0), (changes, 1), (revision.is_published, 2), (draft, 3), else_=4)
    return select(revision.id).where(
        revision.activity_id == Activity.id, revision.superseded_at.is_(None),
        revision.content_purged_at.is_(None), or_(*eligible),
    ).correlate(Activity).order_by(priority, revision.revision_number.desc()).limit(1).scalar_subquery()
