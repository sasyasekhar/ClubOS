"""HTML entry points. Private data is fetched with both existing session bindings."""
from fastapi import APIRouter, HTTPException, Request
from fastapi.templating import Jinja2Templates

from app.services.registration_terms import APPROVED_DOCUMENTS, applicable_documents, registration_available

router = APIRouter(include_in_schema=False)
templates = Jinja2Templates(directory="app/templates")
HEADERS = {
    "Cache-Control": "private, no-store",
    "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'none'",
}
PAGES = {
    "overview": "Overview", "settings": "Settings", "clubs": "Clubs", "club": "Club details", "activities": "Activities",
    "approvals": "Approvals", "revision": "Activity revision", "new-activity": "New activity", "published": "Published activities", "invitations": "Teacher invitations",
    "applications": "Representative applications", "history": "Academic year history", "years": "Academic years",
    "notifications": "Notifications", "teacher-assistance": "Teacher support", "impersonation": "Impersonation",
}
LEGAL = {"terms": "Terms of Service", "privacy": "Privacy Policy", "school-terms": "School terms"}


def render(request, template, **context):
    return templates.TemplateResponse(request, template, context, headers=HEADERS)


@router.get("/")
@router.get("/login")
@router.get("/signup")
def public(request: Request):
    page = request.url.path.strip("/") or "home"
    documents = registration_documents() if page == "signup" else {}
    return render(request, "pages/public.html", page=page, return_url="/", documents=documents)


def registration_documents(*, school: bool = False):
    names = ("privacy", "terms", "school-terms") if school else ("privacy", "terms")
    return {name: {"title": LEGAL[name], "document": APPROVED_DOCUMENTS.get(name)} for name in names}


@router.get("/signup/{path}")
def registration(request: Request, path: str):
    if path not in ("member", "school"):
        raise HTTPException(404)
    return render(request, "pages/register.html", path=path, return_url="/",
                  documents=registration_documents(school=path == "school"),
                  availability={role: registration_available(role) for role in ("student", "teacher", "school")},
                  versions={k: APPROVED_DOCUMENTS[k].version for k in applicable_documents(path) if k in APPROVED_DOCUMENTS})


@router.get("/legal/{name}")
def legal(request: Request, name: str):
    if name not in LEGAL:
        raise HTTPException(404)
    return render(request, "pages/legal.html", name=name, title=LEGAL[name], document=APPROVED_DOCUMENTS.get(name))


@router.get("/app")
@router.get("/app/{page}")
def workspace(request: Request, page: str = "overview"):
    if page not in PAGES:
        raise HTTPException(404)
    headers = {**HEADERS, "Content-Security-Policy": HEADERS["Content-Security-Policy"] + "; img-src 'self' blob:"}
    return templates.TemplateResponse(request, "pages/workspace.html", {"page": page, "title": PAGES[page]}, headers=headers)
