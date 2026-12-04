from datetime import datetime
from typing import Literal

from pydantic import BaseModel


class Notification(BaseModel):
    event_key: str
    kind: str
    occurred_at: datetime
    href: str
    priority: Literal[0, 1]
    decision: str
    deadline: datetime | None
    read_at: datetime | None


class NotificationPage(BaseModel):
    items: list[Notification]
    next_cursor: str | None


class NotificationCount(BaseModel):
    unread_count: int
