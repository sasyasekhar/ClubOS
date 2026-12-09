import {applyStatusStyle, metrics, heading, icon, dateLabel} from "../components/workspace-cards.js";
import { action, countLabel, element, field, formFor, isCount, link, paged, pageURL, query, readable, record, request, section } from "../core/workspace-ui.js";
import { withCursor } from "./workspace-records.js";

export async function platformOverview() {
  const search = query.get("q") || "";
  const data = await request(withCursor("/dashboard/platform?" + new URLSearchParams({q:search})));
  const summary = section("Platform totals");
  const total = data.totals;
  metrics(summary,[["Registered schools",total.schools],["Active schools",total.active_schools],
    ["Clubs",total.clubs],["Students",total.students],["Teachers",total.teachers],
    ["Published activities",total.published],["Awaiting review",total.awaiting_review]]);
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
    record(parent, school.name, [school.active ? "Active" : "Inactive", countLabel(school.clubs,"club"),
      countLabel(school.students,"student"), countLabel(school.teachers,"teacher"),
      countLabel(school.activities,"activity","activities")].filter(Boolean).join(" · "));
  });
}

export async function schoolOverview(ctx) {
  const summary = section(ctx.school || "School administration");
  if (!ctx.year) {
    summary.append(element("p", "There is no active academic year."), link("Manage academic years", pageURL("years")));
    return;
  }
  const [data, school]=await Promise.all([
    request("/academic-years/"+ctx.year.id+"/closure-readiness"), request("/workspace/summary")]);
  const t=school.totals;
  metrics(summary,[["Active clubs",t.active_clubs],["Registered students",t.students],["Registered teachers",t.teachers],
    ["Published activities",t.published],["Awaiting review",t.pending_reviews],["Vacant positions",t.vacancies]]);
  const decisions=section("Pending decisions");
  const links=element("div",null,"workspace-grid"); decisions.append(links);
  for(const [label,count,url] of [["Club requests",t.club_requests,"clubs"],
    ["Representative requests",t.applications,"applications"],["Teacher assistance",t.teacher_assistance,"teacher-assistance"]]) {
    const tile=link(null,pageURL(url),"club-card");
    if (isCount(count)) tile.append(element("strong",count));
    tile.append(element("span",label)); links.append(tile);
  }
  const recent=section("Recent administrative activity");
  paged(recent,school.recent_admin_actions,(parent,event)=>record(parent,readable(event.action),dateLabel(event.occurred_at)));
  const year=section("Academic year");
  year.append(element("p",ctx.year.name+" · "+readable(data.window_status)));
  if(data.completion_deadline_at) {
    const remaining=element("p"); year.append(remaining);
    const deadline=Date.parse(data.completion_deadline_at);
    const update=()=>{const hours=Math.max(0,Math.ceil((deadline-Date.now())/3600000));
      remaining.textContent=hours ? Math.floor(hours/24)+" days "+hours%24+" hours remaining" : "Completion window ended";};
    update(); setInterval(update,60000);
  }
  year.append(link("View year and closure status",pageURL("years",{year:ctx.year.id})),
    link("Academic year history",pageURL("history")));

}

const titles = {
  representative_vacancy:"A club needs a new representative",
  teacher_assistance:"Teacher assignment requested",teacher_assistance_outcome:"Teacher assistance update",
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

export function notificationRows(parent, items) {
  const groups = new Map();
  for (const item of items) {
    if (!groups.has(item.priority)) {
      const group=element("div",null,"inbox-section");
      group.append(element("h3",item.priority===0 ? "Needs attention" : "Updates"));
      parent.append(group); groups.set(item.priority,group);
    }
    const title = titles[item.kind] || "Club update";
    const row=element("div",null,"compact-row"); row.dataset.read=Boolean(item.read_at);
    const dot=element("span",null,"unread-dot"); dot.setAttribute("aria-hidden","true");
    const symbol=element("span",null,"club-icon notification-tone");
    const decision=item.kind==="deadline_rejection" ? "REJECTED" : item.decision;
    const statusIcon=applyStatusStyle(symbol,decision);
    symbol.append(icon(statusIcon || (item.priority===0 ? "review" : "bell")));
    const content=link(null,item.href,"row-content row-link");
    content.append(element("h3",title + (item.decision ? " · "+readable(item.decision) : "")));
    const time=element("time",dateLabel(item.occurred_at));
    time.dateTime=item.occurred_at; time.title=new Date(item.occurred_at).toLocaleString();
    content.append(element("span",item.read_at ? "Read · " : "Unread · ","sr-only"),time);
    if(item.deadline) content.append(element("span","Due "+dateLabel(item.deadline),"deadline"));
    row.append(dot,symbol,content);
    if(!item.read_at) {
      const form=formFor(row,"Mark "+title+" as read");
      action(form,"Mark as read",()=>({url:"/notifications/"+encodeURIComponent(item.event_key)+"/read",replay:true}));
    }
    groups.get(item.priority).append(row);
  }
  if(!items.length) parent.append(element("p","You’re all caught up.","empty-state"));
}

export async function notificationInbox() {
  const data=await request(withCursor("/notifications"));
  const unread=await unreadCount();
  const inbox=element("section",null,"panel");
  document.getElementById("page-body").append(inbox);
  const header=heading(inbox,"Inbox");
  if (isCount(unread)) header.append(element("span",unread+" unread"));
  if (isCount(unread) && unread > 0) {
    const form=formFor(header,"Read all notifications");
    action(form,"Mark all as read",()=>({url:"/notifications/read-all"}));
    form.querySelector("button").className="button button--secondary";
  }
  notificationRows(inbox,data.items);
  if(data.next_cursor) {
    const params=new URLSearchParams({after:data.next_cursor});
    inbox.append(link("Next page","/app/notifications?"+params,"button button--secondary"));
  }
}
