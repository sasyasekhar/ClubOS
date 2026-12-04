import { action, element, field, formFor, link, paged, pageURL, query, readable, record, request, section } from "../core/workspace-ui.js";
import { withCursor } from "./workspace-records.js";

export async function platformOverview() {
  const search = query.get("q") || "";
  const data = await request(withCursor("/dashboard/platform?" + new URLSearchParams({q:search})));
  const summary = section("Platform totals");
  const total = data.totals;
  record(summary, total.schools + " registered schools", total.active_schools + " active · " + total.inactive_schools + " inactive");
  record(summary, total.clubs + " clubs", total.students + " students · " + total.teachers + " teachers");
  record(summary, total.activities + " activities", total.published + " published · " + total.awaiting_review + " revisions awaiting review");
  const directory = section("School directory");
  const form = formFor(directory, "Search schools");
  const input = field(form, "q", "School name", "search", {value:search, optional:true, max:200});
  const submit = element("button", "Search schools", "button button--secondary");
  form.append(submit);
  form.addEventListener("submit", event => {
    event.preventDefault();
    location.assign(pageURL("overview", input.value.trim() ? {q:input.value.trim()} : {}));
  });
  paged(directory, data, (parent, school) => {
    record(parent, school.name, [school.active ? "Active" : "Inactive", school.clubs + " clubs",
      school.students + " students", school.teachers + " teachers", school.activities + " activities"].join(" · "));
  });
}

export async function schoolOverview(ctx) {
  const summary = section(ctx.school || "School administration");
  if (!ctx.year) {
    summary.append(element("p", "There is no active academic year."), link("Manage academic years", pageURL("years")));
    return;
  }
  const data = await request("/academic-years/" + ctx.year.id + "/closure-readiness");
  record(summary, ctx.year.name, data.counts.PENDING + " pending reviews · " + data.counts.DRAFT + " drafts · " +
    data.counts.APPROVED + " approved revisions · " + data.pending_review_attention_count + " pending reviews needing attention");
  summary.append(link("View year and closure status", pageURL("years", {year:ctx.year.id})));
}

const titles = {
  teacher_invitation:"Teacher invitation", awaiting_review:"Activity awaiting review", review_reminder:"Review due before closure",
  unresolved_review:"Activity needs administrator attention", closure_deadline:"Club completion deadline",
  closure_request:"Academic year closure requested", window_expired:"Completion window ended",
  application_pending:"Representative application awaiting review", club_request:"Club awaiting review",
  activity_decision:"Activity review", club_decision:"Club registration", application_decision:"Representative application",
  deadline_rejection:"Activity rejected at the closure deadline", membership_change:"Representative membership ended",
  invitation_response:"Teacher invitation",
};

let countRequest;
export function unreadCount() {
  countRequest ??= request("/notifications/unread-count").then(data => data.unread_count);
  return countRequest;
}

export async function notificationInbox() {
  const data = await request(withCursor("/notifications"));
  const unread = await unreadCount();
  const inbox = section("Inbox");
  inbox.append(element("p", unread + " unread"));
  if (unread) action(formFor(inbox,"Read all notifications"), "Mark all as read", () => ({url:"/notifications/read-all"}));
  const groups = new Map();
  paged(inbox, data, (_, item) => {
    if (!groups.has(item.priority)) groups.set(item.priority, section(item.priority === 0 ? "Needs attention" : "Updates", inbox));
    const decision = item.kind === "invitation_response" ? readable(item.decision.split("_").at(-1)) : readable(item.decision);
    const title = titles[item.kind] + (decision && item.kind !== "membership_change" ? " · " + decision : "");
    const detail = [item.read_at ? "Read" : "Unread", new Date(item.occurred_at).toLocaleString()];
    if (item.deadline) detail.push("Deadline " + new Date(item.deadline).toLocaleString());
    const row = record(groups.get(item.priority), title, detail.join(" · "));
    row.append(link("View related record", item.href));
    if (!item.read_at) action(formFor(row,"Mark " + title + " as read"), "Mark as read",
      () => ({url:"/notifications/" + encodeURIComponent(item.event_key) + "/read", replay:true}));
  });
}
