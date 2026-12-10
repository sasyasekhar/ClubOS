import { acknowledgeNotification, notificationLink, unreadCount } from "../components/notification-receipts.js";
import {applyStatusStyle, metrics, icon, dateLabel} from "../components/workspace-cards.js";
import { action, button, countLabel, element, field, formFor, isCount, link, message, paged, pageURL, query, readable, record, request, section } from "../core/workspace-ui.js";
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

export function notificationRows(parent, items, onRead) {
  for (const item of items) {
    let group=parent.querySelector(`[data-priority="${item.priority}"]`);
    if (!group) {
      group=element("div",null,"inbox-section");
      group.dataset.priority=item.priority;
      group.append(element("h3",item.priority===0 ? "Needs attention" : "Updates"));
      parent.append(group);
    }
    const title = titles[item.kind] || "Club update";
    const row=element("div",null,"compact-row notification-row");
    const dot=element("span",null,"unread-dot"); dot.setAttribute("aria-hidden","true");
    const symbol=element("span",null,"club-icon notification-tone");
    const decision=item.kind==="deadline_rejection" ? "REJECTED" : item.decision;
    const statusIcon=applyStatusStyle(symbol,decision);
    symbol.append(icon(statusIcon || (item.priority===0 ? "review" : "bell")));
    const content=link(null,notificationLink(item),"row-content row-link");
    content.append(element("h3",title + (item.decision ? " · "+readable(item.decision) : "")));
    const time=element("time",dateLabel(item.occurred_at));
    time.dateTime=item.occurred_at; time.title=new Date(item.occurred_at).toLocaleString();
    content.append(time);
    if(item.deadline) content.append(element("span","Due "+dateLabel(item.deadline),"deadline"));
    row.append(dot,symbol,content);
    if (onRead) {
      const control=button("Mark as read",()=>onRead(item.event_key,row),"button button--quiet");
      control.setAttribute("aria-label","Mark as read: "+title);
      row.append(control);
    } else {
      const form=formFor(row,"Mark "+title+" as read");
      action(form,"Mark as read",()=>({url:"/notifications/"+encodeURIComponent(item.event_key)+"/read",replay:true}));
    }
    group.append(row);
  }
  if (!items.length && !onRead) parent.append(element("p","You're all caught up!","empty-state"));
}

async function removeNotifications(rows) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const duration = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--motion-normal")) || 170;
  await Promise.all(rows.map(async row=>{
    row.inert=true;
    if (!reduced) {
      row.classList.add("notification-dismissing");
      const animation = row.animate([
        {height:row.getBoundingClientRect().height+"px",opacity:1},
        {height:"0px",paddingBlock:"0px",borderBlockWidth:"0px",opacity:0},
      ],{duration,easing:"ease-out",fill:"forwards"});
      await animation.finished.catch(()=>{});
    }
    const group=row.parentElement;
    row.remove();
    if (!group.querySelector(".notification-row")) group.remove();
  }));
}

export async function notificationInbox() {
  const [data, initialCount]=await Promise.all([request(withCursor("/notifications")),unreadCount().catch(()=>null)]);
  const inbox=section("Inbox");
  const title=inbox.querySelector("h2");
  title.tabIndex=-1;
  const header=element("div",null,"section-heading");
  title.before(header);
  header.append(title);
  const countLabel=element("span");
  const clear=button("Mark all as read",()=>void acknowledge());
  header.append(countLabel,clear);
  const rows=element("div");
  const status=element("p",null,"feedback");
  status.setAttribute("role","status");
  const empty=element("p","You're all caught up!","empty-state");
  const first=link("View unread notifications",pageURL("notifications"),"button button--secondary");
  const more=button("Load more",()=>void loadMore());
  inbox.append(rows,status,empty,first,more);
  let count=initialCount;
  let cursor=data.next_cursor;
  let busy=false;

  function update() {
    const hasRows=Boolean(rows.querySelector(".notification-row:not([inert])"));
    countLabel.textContent=isCount(count) ? count+" unread" : "";
    clear.hidden=!(hasRows || cursor || count>0);
    more.hidden=!cursor;
    first.hidden=hasRows || Boolean(cursor) || !(count>0);
    empty.hidden=hasRows || Boolean(cursor) || count>0;
  }

  function setBusy(value) {
    busy=value;
    for (const control of inbox.querySelectorAll("button")) control.disabled=value;
  }

  async function acknowledge(key, row) {
    if (busy) return;
    const trigger = document.activeElement;
    const focusWasOnRemovedControl = row?.contains(trigger) || trigger===clear;
    setBusy(true);
    status.textContent="";
    let restoreFocus=false;
    try {
      const remaining=await acknowledgeNotification(key);
      count=remaining ?? await unreadCount().catch(()=>null);
      const dismiss=row ? [row] : Array.from(rows.querySelectorAll(".notification-row"));
      if (!row || count===0) cursor=null;
      if (focusWasOnRemovedControl) {
        const next=Array.from(rows.querySelectorAll(".row-link")).find(anchor=>!dismiss.some(item=>item.contains(anchor)));
        (next || title).focus();
      }
      await removeNotifications(dismiss);
      update();
      status.textContent=row ? "Notification marked as read." : "Notifications marked as read.";
    } catch (error) {
      status.textContent=message(error);
      restoreFocus=focusWasOnRemovedControl;
    } finally {
      setBusy(false);
      if (restoreFocus) trigger.focus();
    }
  }

  async function loadMore() {
    if (busy || !cursor) return;
    setBusy(true);
    status.textContent="Loading notifications…";
    try {
      const next=await request("/notifications?"+new URLSearchParams({after:cursor}));
      notificationRows(rows,next.items,acknowledge);
      cursor=next.next_cursor;
      update();
      if (!cursor && document.activeElement===document.body) title.focus();
      status.textContent="";
    } catch(error) {
      status.textContent=message(error);
    } finally {
      setBusy(false);
    }
  }

  notificationRows(rows,data.items,acknowledge);
  update();
}
