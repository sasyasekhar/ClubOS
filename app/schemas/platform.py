from uuid import UUID

from pydantic import BaseModel


class SchoolCounts(BaseModel):
    clubs: int
    students: int
    teachers: int
    activities: int


class SchoolOverview(SchoolCounts):
    name: str
    active: bool


class PlatformTotals(SchoolCounts):
    schools: int
    active_schools: int
    inactive_schools: int
    published: int
    awaiting_review: int


class PlatformOverview(BaseModel):
    totals: PlatformTotals
    items: list[SchoolOverview]
    next_cursor: UUID | None
