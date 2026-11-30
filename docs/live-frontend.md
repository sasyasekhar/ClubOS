# Live workspace

Run from the repository root with Python 3.14 and the existing development PostgreSQL settings. Apply the migration to the intended development database, then launch FastAPI.

```sh
source .venv/bin/activate
alembic upgrade head
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000 --no-proxy-headers
```

The landing page is at `/`, login at `/login`, registration choices at `/signup`, and the authenticated workspace at `/app`. FastAPI serves the checked-in stylesheet. Rebuild it after editing the CSS with Node 24.22.3, `npm ci` and `npm run build`.

| Workspace route | Supported work |
| --- | --- |
| `/app/overview` | Member review queues and publications, school administration, designated teacher closure request |
| `/app/clubs`, `/app/club?club=…` | Related clubs, requests, school review, teacher selection, representative membership management and activity drafting |
| `/app/activities`, `/app/revision?club=…&activity=…&revision=…` | Edit, attach scanned files, submit, review, correct, replace and recover a previous publication |
| `/app/published` | Current school publications |
| `/app/invitations`, `/app/applications` | Teacher replies, student applications and school administrator selection |
| `/app/history`, `/app/years` | Browse past publications, create academic years, designate a closure teacher, confirm closure, export, archive and carry clubs forward |
| `/app/notifications` | Backend pending-review alerts for teachers and school administrators |
| `/app/impersonation` | Same-school eligible account search, reason, confirmation, timed representation and end action |

Refresh and browser navigation load the same HTML route. These shells contain no private records. Each data request carries the HttpOnly cookie and tab binding. Private data and mutations remain scoped by backend services. Same-name impersonation results use the account ID and role already returned by the approved endpoint. The live countdown uses the server clock and absolute expiry. The presentation rechecks current state on a full page load. The general publication feed has a backend maximum of 50 results per request and no pagination cursor. Historical publications use the existing cursor. Notifications have no general inbox or read-state API. The Platform Owner has a signed-in account shell and sign-out. There is no owner operations dashboard API.

## Registration release gate

Both public registration POST routes check the server-side release manifest before invoking their atomic registration services. It starts empty. Terms and privacy routes display publication status and essential-cookie information. No draft is presented as an approved document. Registration acceptance is recorded in the same transaction as account creation, with the timestamp and document versions and hashes in `registration_acceptances`. The database records presentation of the privacy notice separately from acceptance of terms. Existing accounts receive no retroactive acceptance.

Before activating a registration path, approve and archive immutable versions of the applicable texts, including school-level terms. Decide which schools may authorize student enrollment, how that authority will be verified, when parental authorization is required, and how it will be obtained, verified, revoked and retained. Implement the approved safeguards, including verification of authority to accept on behalf of a school, before listing the path in the release manifest. Obtain jurisdiction-specific review of notices, cookies and record retention. The registration checkbox supplies no evidence of parental or school authorization.

Production deployment also requires the existing private production attachment storage integration, a working malware scanner, exact HTTPS `PUBLIC_ORIGIN`, and an authorized database migration. The local storage provider is limited to development and testing.

## Browser verification

The design suite runs with `npm run test:frontend`. The live suite requires a disposable, local PostgreSQL database named `clubos_browser_test`. Point the existing `DB_*` settings at it, migrate with `alembic upgrade head`, install the pinned Playwright browser binaries and run `npm run test:live`. Each run adds synthetic users and independent schools for each browser. The test runner generates credentials at runtime. The CI database service is discarded after the run. The live suite turns off tracing to avoid persisting credentials.
