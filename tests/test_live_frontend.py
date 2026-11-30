from datetime import datetime, timezone
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from app.config.database import get_db
from app.main import app
from app.models.registration_acceptance import RegistrationAcceptance
from app.services import registration_terms as legal
from test_school_registration import db, make_registration
from test_academic_year_closure_workflow import client, scenario


@pytest.mark.parametrize("path", ["/", "/login", "/signup", "/signup/member", "/signup/school",
                                 "/legal/terms", "/legal/privacy", "/legal/school-terms", "/app/revision"])
def test_page_shells_are_private_and_have_no_embedded_account_data(path):
    response = TestClient(app).get(path)
    assert response.status_code == 200
    assert response.headers["cache-control"] == "private, no-store"
    assert "form-action 'none'" in response.headers["content-security-policy"]
    assert "Morgan Bell" not in response.text


def test_workspace_discovery_checks_sessions_and_school(client, scenario):
    assert client.get("/workspace/context").status_code == 401
    assert client.get("/workspace/context", headers=scenario.auth("unassigned")).status_code == 403
    own = client.get("/workspace/context", headers=scenario.auth("student")).json()
    assert own["year"]["id"] == str(scenario.years["active"])
    directory = client.get("/workspace/teacher-options?q=teacher", headers=scenario.auth("student")).json()
    ids = {row["id"] for row in directory["items"]}
    assert str(scenario.accounts["teacher"]) in ids
    assert str(scenario.accounts["other_teacher"]) not in ids
    assert client.get("/workspace/teacher-options?q=teacher", headers=scenario.auth("teacher")).status_code == 403
    assert client.get("/workspace/club-requests", headers=scenario.auth("unassigned")).status_code == 403


def test_public_registration_requires_approved_documents_and_records_acceptance_atomically(db, monkeypatch):
    monkeypatch.setitem(app.dependency_overrides, get_db, lambda: db)
    client = TestClient(app)
    data = make_registration().model_dump(mode="json", exclude_none=True)
    assert client.post("/auth/register-school", json=data).status_code == 403
    docs = {name: legal.Document("fixture-v1", name + " solely for testing") for name in ("terms", "privacy", "school-terms")}
    monkeypatch.setattr(legal, "APPROVED_DOCUMENTS", docs)
    monkeypatch.setattr(legal, "APPROVED_REGISTRATION_PATHS", {"school", "teacher"})
    assert client.post("/auth/register-school", json=data).status_code == 422
    data["acceptance"] = {"terms_accepted": True, "versions": {k:v.version for k,v in docs.items()}}
    assert client.post("/auth/register-school", json=data).status_code == 422
    data["acceptance"]["school_terms_accepted"] = True
    response = client.post("/auth/register-school", json=data)
    assert response.status_code == 201
    receipt = db.get(RegistrationAcceptance, UUID(response.json()["admin_account_id"]))
    assert receipt.accepted_at <= datetime.now(timezone.utc)
    assert receipt.school_id == UUID(response.json()["school_id"])
    assert receipt.terms["version"] == receipt.school_terms["version"] == receipt.privacy_notice_presented["version"] == "fixture-v1"
    member = {"school_code": response.json()["school_code"], "account_type": "STUDENT",
              "full_name": "Fixture member", "username": uuid4().hex, "email": f"{uuid4().hex}@example.com",
              "password": uuid4().hex, "acceptance": {"terms_accepted": True, "versions": {"terms":"fixture-v1","privacy":"fixture-v1"}}}
    assert client.post("/auth/register", json=member).status_code == 403
    member["account_type"] = "TEACHER"
    member["acceptance"]["versions"]["terms"] = "old-version"
    assert client.post("/auth/register", json=member).status_code == 422
    member["acceptance"]["versions"]["terms"] = "fixture-v1"
    assert client.post("/auth/register", json=member).status_code == 201
