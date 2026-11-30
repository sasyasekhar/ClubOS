"""Only approved, versioned documents may be added to the release manifest."""
from dataclasses import dataclass
from hashlib import sha256

from fastapi import HTTPException

from app.models.registration_acceptance import RegistrationAcceptance


@dataclass(frozen=True)
class Document:
    version: str
    text: str


APPROVED_DOCUMENTS: dict[str, Document] = {}
# Each path needs a separately reviewed authorization mechanism before release.
APPROVED_REGISTRATION_PATHS: frozenset[str] = frozenset()


def applicable_documents(path):
    return ("terms", "privacy", "school-terms") if path == "school" else ("terms", "privacy")


def registration_available(path):
    return path in APPROVED_REGISTRATION_PATHS and all(
        name in APPROVED_DOCUMENTS for name in applicable_documents(path)
    )


def require_acceptance(path, acceptance):
    if not registration_available(path):
        raise HTTPException(403, "Public registration is awaiting approval.")
    expected = {name: APPROVED_DOCUMENTS[name].version for name in applicable_documents(path)}
    if not acceptance or not acceptance.terms_accepted or acceptance.versions != expected:
        raise HTTPException(422, "Review the current documents and accept the applicable terms.")
    if path == "school" and not acceptance.school_terms_accepted:
        raise HTTPException(422, "Accept the school terms to register your school.")
    return {name: {"version": version, "sha256": sha256(APPROVED_DOCUMENTS[name].text.encode()).hexdigest()}
            for name, version in expected.items()}


def record_acceptance(db, account, documents, school=False):
    if documents:
        db.add(RegistrationAcceptance(account_id=account.id, school_id=account.school_id,
                                      terms=documents["terms"], privacy_notice_presented=documents["privacy"],
                                      school_terms=documents["school-terms"] if school else None))
