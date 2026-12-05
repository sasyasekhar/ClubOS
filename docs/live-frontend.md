# Live workspace

Run from the repository root with Python 3.14 and the existing development PostgreSQL settings. Apply the migration to the intended development database, then launch FastAPI.

```sh
source .venv/bin/activate
alembic upgrade head
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers
```

The landing page is at `/`, login at `/login`, registration choices at `/signup`, and the authenticated workspace at `/app`. FastAPI serves the checked-in stylesheet. Rebuild it after editing the CSS with Node 24.22.3, `npm ci` and `npm run build`.

## Production pages

| Route | Supported work |
| --- | --- |
| `/` | Public landing page |
| `/login` | Sign in through the existing account and session system |
| `/signup`, `/signup/member`, `/signup/school` | Registration choices and gated member and school registration |
| `/legal/terms`, `/legal/privacy`, `/legal/school-terms` | Terms and privacy publication status |
| `/app`, `/app/overview` | Member queues and recent publications, School Admin activity and closure summary, designated teacher closure request, and Platform Owner totals and school search |
| `/app/clubs`, `/app/club?club=…` | Club requests and decisions, representative membership management, teacher selection and activity drafting |
| `/app/activities`, `/app/revision?club=…&activity=…&revision=…` | Member activity queues and revision details, scanning and attachments, submission, review, correction, replacement and previous-publication recovery |
| `/app/published` | Paginated publications for the active school year |
| `/app/invitations` | Teacher invitation responses |
| `/app/applications` | Student applications and decisions, and School Admin review of applications for carried-forward clubs |
| `/app/history`, `/app/history?year=…` | Historical academic years and their paginated publications |
| `/app/years`, `/app/years?year=…` | Create years, designate a closure teacher, monitor pending activities, confirm closure, export, archive and carry forward selected clubs |
| `/app/notifications` | Inbox for students, teachers and assigned School Admins, with unread count and read actions |
| `/app/impersonation` | Search eligible same-school accounts and manage the authenticated tab's impersonation |

Workspace HTML contains only the page shell. API requests use the HttpOnly session cookie and tab binding. Data and actions are authorized per request. The impersonation countdown uses the server clock and the session's absolute expiry.

## Day 28 operating behavior

- The Platform Owner sees total registered schools and their active and inactive breakdown, all registered student and teacher accounts by role, clubs, distinct activity records, current publication flags and pending revision counts. The school directory contains school names, activation status and counts. The service uses the existing owner role and login. The repository has no approved owner provisioning workflow.
- Current publication pages use stable activity creation order with the activity ID as a tiebreaker. Replacing a publication between page requests leaves its position fixed. The current cursor also carries the active year. Historical feeds continue to use activity date and revision ID. Pass the returned `next_cursor` as `after`. Each page accepts a `limit` from 1 to 50. Existing list responses remain available.
- The single header bell links to the inbox on desktop and mobile. Its two groups put actionable notices before informational updates. Sources include workflow records and the existing pending review alerts. Previews contain event types, decisions and timestamps. Linked pages check the viewer's current role, school and record permissions independently.
- Notification read receipts store the recipient, source event key, year, read timestamp and optional source audit key. Actions use PostgreSQL's unique `(account_id, event_key)` constraint. Read all applies to the authorized inbox when that request executes. Active tasks disappear as they resolve or the recipient loses access. Read state only needs to last while an event can appear. Audit-backed updates and linked receipts expire with the existing audit cleanup. Receipts tied to accounts and years cascade if their parent is removed. The lifespan and pruning rules for receipts whose business source has become permanently unavailable still need a product decision.
- Alembic revision `14da2800ac01` adds the notification receipts table and the current and historical publication indexes. Apply the migration with `alembic upgrade head` before serving the updated app. There are no new environment settings.

## Workflows awaiting product decisions

| Workflow | Current capability and decision needed |
| --- | --- |
| Representative application withdrawal | Students can apply and see their decisions. Define who can withdraw at each stage, including after selection, and whether another application is allowed. |
| Representative application resubmission | Admins can request changes. Define what an applicant edits, how a revised application is submitted, and which submission and review history is retained. Club registration has its own resubmission workflow. |
| Unsuccessful competing applications | An admin can review and reject the remaining pending applicants individually. Selection removes the option to select a competitor. Decide whether selection should automatically resolve outstanding applications and what decision applicants should see. |
| Ordinary draft deletion and recovery | An internal service supports recovery markers. Restoring a prior approved publication as a new draft is available to eligible students. Decide who can delete or recover ordinary drafts and how deletion changes draft visibility. |
| Audit records and login history | The system records operational history and review attribution. Define exactly which roles can browse which records, which fields to redact, and whether any exports are authorized. |
| School settings and profiles | Schools can designate a closure teacher. The profile control displays identity and sign-out. Approve additional editable fields, eligible roles and any verification requirements. |
| Owner provisioning and notification retention | Approve a controlled owner provisioning procedure and any retention or deletion requirements for receipts after their source event stops appearing. |

## Registration release gate

Both public registration POST routes check the server-side release manifest before invoking their atomic registration services. It starts empty. Terms and privacy routes display publication status and essential-cookie information. No draft is presented as an approved document. Registration acceptance is recorded in the same transaction as account creation, with the timestamp and document versions and hashes in `registration_acceptances`. The database records presentation of the privacy notice separately from acceptance of terms. Existing accounts receive no retroactive acceptance.

Before activating a registration path, approve and archive immutable versions of the applicable texts, including school-level terms. Decide which schools may authorize student enrollment, how that authority will be verified, when parental authorization is required, and how it will be obtained, verified, revoked and retained. Implement the approved safeguards, including verification of authority to accept on behalf of a school, before listing the path in the release manifest. Obtain jurisdiction-specific review of notices, cookies and record retention. The registration checkbox supplies no evidence of parental or school authorization.

Production deployment requires an approved private attachment provider, a working malware scanner with current signatures, an exact HTTPS `PUBLIC_ORIGIN`, and an authorized database migration. The local attachment provider supports development and testing. Verify access controls at the ingress, scheduled maintenance and closure finalization, backups and an isolated restore drill, monitoring, and deployment rollback before release. Owner access requires an approved provisioning procedure if operators need to create an owner. The registration release gate is separate from signed-in workspace access.

## Browser verification

The design suite runs with `npm run test:frontend`. The live suite requires a disposable, local PostgreSQL database named `clubos_browser_test`. Point the existing `DB_*` settings at it, migrate with `alembic upgrade head`, install the pinned Playwright browser binaries and run `npm run test:live`. Each run adds synthetic users and independent schools for each browser. The test runner generates credentials at runtime. The CI database service is discarded after the run. The live suite turns off tracing to avoid persisting credentials.

## Production API inventory

The OpenAPI schema is served at `/openapi.json`, with API documentation at `/docs` and `/redoc`. FastAPI serves assets under `/static/`. The `/dev/design` routes require loopback development mode.

### System

| Method | Path |
| --- | --- |
| `GET` | `/health` |

### Authentication

| Method | Path |
| --- | --- |
| `POST` | `/auth/register-school` |
| `POST` | `/auth/register` |
| `POST` | `/auth/login` |
| `GET` | `/auth/me` |
| `POST` | `/auth/heartbeat` |
| `POST` | `/auth/logout` |

### Administrator Impersonation

| Method | Path |
| --- | --- |
| `GET` | `/admin/impersonation/eligible-accounts` |
| `POST` | `/admin/impersonation/start` |
| `GET` | `/admin/impersonation/current` |
| `POST` | `/admin/impersonation/end` |
| `GET` | `/admin/impersonation/published-activities` |
| `GET` | `/admin/impersonation/dashboard` |
| `GET` | `/admin/impersonation/dashboard/clubs/{club_id}` |
| `GET` | `/admin/impersonation/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}` |
| `GET` | `/admin/impersonation/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/attachments/{attachment_id}` |
| `POST` | `/admin/impersonation/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/review` |
| `GET` | `/admin/impersonation/published-activities/page` |

### Member Dashboard

| Method | Path |
| --- | --- |
| `GET` | `/dashboard` |
| `GET` | `/dashboard/clubs/{club_id}` |

### Platform Overview

| Method | Path |
| --- | --- |
| `GET` | `/dashboard/platform` |

### Academic Years

| Method | Path |
| --- | --- |
| `POST` | `/academic-years` |
| `GET` | `/academic-years` |
| `GET` | `/academic-years/closure-teacher` |
| `PUT` | `/academic-years/closure-teacher` |
| `GET` | `/academic-years/{year_id}/closure-readiness` |
| `GET` | `/academic-years/{year_id}/closure-request` |
| `POST` | `/academic-years/{year_id}/closure-request` |
| `POST` | `/academic-years/{year_id}/confirm-closure` |
| `POST` | `/academic-years/{year_id}/archive` |
| `GET` | `/academic-years/{target_year_id}/rollover-candidates` |
| `POST` | `/academic-years/{target_year_id}/rollover-clubs` |
| `POST` | `/academic-years/{year_id}/export` |
| `GET` | `/academic-years/history` |
| `GET` | `/academic-years/{year_id}/published-activities` |
| `GET` | `/academic-years/{year_id}/pending-review-alerts` |

### Clubs

| Method | Path |
| --- | --- |
| `POST` | `/clubs` |
| `POST` | `/clubs/{club_id}/reviews` |
| `POST` | `/clubs/{club_id}/resubmit` |
| `GET` | `/clubs/teacher-invitations` |
| `POST` | `/clubs/{club_id}/teacher-invitation` |
| `GET` | `/clubs/{club_id}/eligible-teachers` |
| `POST` | `/clubs/{club_id}/select-teacher` |
| `POST` | `/clubs/{club_id}/replace-teacher` |
| `POST` | `/clubs/{club_id}/memberships/{membership_id}/end` |
| `POST` | `/clubs/{club_id}/memberships/{membership_id}/rejoin` |
| `GET` | `/clubs/available-representative-positions` |
| `GET` | `/clubs/my-representative-applications` |
| `POST` | `/clubs/{club_id}/representative-applications` |
| `GET` | `/clubs/{club_id}/representative-applications` |
| `POST` | `/clubs/{club_id}/representative-applications/{application_id}/review` |

### Activities

| Method | Path |
| --- | --- |
| `GET` | `/clubs/{club_id}/activities/{activity_id}/previous-version` |
| `POST` | `/clubs/{club_id}/activities/{activity_id}/restore-previous-version` |
| `GET` | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}` |
| `PUT` | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}` |
| `POST` | `/clubs/{club_id}/activities` |
| `POST` | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/submit` |
| `POST` | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/review` |
| `POST` | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/correct` |
| `POST` | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/replace` |
| `POST` | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/attachments` |
| `GET` | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/attachments/{attachment_id}` |

### Activity Publications

| Method | Path |
| --- | --- |
| `GET` | `/activities/published` |
| `GET` | `/activities/published/page` |

### Workspace

| Method | Path |
| --- | --- |
| `GET` | `/workspace/context` |
| `GET` | `/workspace/club-requests` |
| `GET` | `/workspace/teacher-options` |
| `GET` | `/workspace/clubs/{club_id}/student-actions` |
| `GET` | `/workspace/clubs/{club_id}/representatives` |
| `GET` | `/workspace/years/{year_id}` |

### Notifications

| Method | Path |
| --- | --- |
| `GET` | `/notifications` |
| `GET` | `/notifications/unread-count` |
| `POST` | `/notifications/read-all` |
| `POST` | `/notifications/{key}/read` |

## Workspace refinements

| Page | What to explore |
| --- | --- |
| Overview | School-scoped totals, role-specific queues and recent work. The Platform Owner sees aggregate school information. |
| Clubs | Browse active clubs. During registration, choose an eligible teacher from the school directory or request help. The assigned School Admin can invite a teacher, who can accept or decline. |
| Applications | Apply to an eligible student representative opening. An administrator can review applicants and select a representative. |
| Activities → New activity | Choose a represented club and start typing. Incomplete drafts autosave. Submission requires a title, description and date. A conflicting edit prompts the author to reload. |
| Profile → Settings | Change display name or password. A password change revokes sessions. Student and teacher deactivation requires password confirmation, ends current memberships and retains historical records. |
| Registration | Open the terms or privacy document in a dialog and close it to return to the registration form. |

The new read endpoints are `GET /workspace/summary`, `/workspace/school-clubs`, `/workspace/teacher-assistance` and `/account/settings`. The existing `GET /workspace/teacher-options` also supports browsing without a search string. The mutation endpoints are:

| Method | Path |
| --- | --- |
| POST | `/clubs/{club_id}/activity-drafts` |
| PUT | `/clubs/{club_id}/activities/{activity_id}/revisions/{revision_id}/autosave` |
| POST | `/clubs/{club_id}/teacher-assistance` |
| POST | `/clubs/{club_id}/teacher-assistance/{request_id}` |
| PATCH | `/account/profile` |
| POST | `/account/password` |
| POST | `/account/deletion` |

Apply the four sequential Alembic revisions before running this version. Revision `29a01f8b1001` supports partial drafts and edit versions, `29a01f8b1002` adds teacher assistance, `29a01f8b1003` tracks representative vacancies across successive selections, and `29a01f8b1004` records account deactivation. Deactivation records remain pending erasure policy. Administrative succession, retention periods, backup expiry, and approved registration documents require operator or product-owner decisions before production use.
