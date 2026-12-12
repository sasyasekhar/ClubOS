import { teacherActivities } from "./teacher-work.js";
import { teacherPicker } from "../components/teacher-picker.js";
import { acknowledgeOpenedNotification, unreadCount } from "../components/notification-receipts.js";
import { displayIdentityImage, profileImageURL } from "../components/identity-image.js";
import { icon } from "../components/workspace-cards.js";
import { accountSettings } from "./account-settings.js";
import { approvalsPage } from "./workspace-approvals.js";
import { newActivity, saveBeforeLeaving } from "./activity-editor.js";
import { memberHome } from "./workspace-home.js";
import { platformOverview, schoolOverview, notificationInbox } from "./workspace-overview.js";
import { manageYear } from "./year-management.js";
import { authFetch, signOut } from "../session.js";
import { mountAccountSearch } from "../components/account-search.js";
import { action, button, byId, element, field, formFor, isCount, link, message, paged, pageURL, query, readable, record, request, section } from "../core/workspace-ui.js";
import { teacherAssistancePage, applicationsPage, clubPage, clubsPage, identifier, invitationsPage, publication, revisionPage, revisionRow, withCursor } from "./workspace-records.js";

const root = document.querySelector(".live-workspace");
const page = root.dataset.page;
const contexts = {
  "teacher-assistance":["Teacher support","users"],
  overview:["Overview","grid"], clubs:["Clubs","school"], approvals:["Approvals","review"], activities:["Activities","review"],
  published:["Published activities","forms"], applications:["Representative requests","users"], invitations:["Invitations","inbox"],
  history:["Year history","layers"], notifications:["Notifications","bell"], years:["Academic years","calendar"],
  impersonation:["Impersonation","users"],
};
function destinations(ctx) {
  if(ctx.role==="PLATFORM_OWNER") return ["overview"];
  if(ctx.role==="STUDENT" && !ctx.state) return ["overview","clubs","approvals","history"];
  if(ctx.role==="TEACHER") return ["overview","activities","clubs","history"];
  if(ctx.state) return ["overview","clubs","activities","published"];
  const items = {
    SCHOOL_ADMIN:["overview","clubs","published","applications","teacher-assistance","years","history","notifications","impersonation"],
  };
  return items[ctx.role] || ["overview"];
}
function navLink(key, ctx) {
  const [label,symbol]=contexts[key];
  const a=link(null,pageURL(key),"");
  a.title=label; a.setAttribute("aria-label",label);
  a.append(icon(symbol),element("span",label,"rail-label"));
  const alias=ctx.role==="STUDENT" && !ctx.state
    ? {activities:"approvals",revision:"approvals","new-activity":"approvals",club:"clubs",applications:"clubs",published:"overview"}
    : {revision:"activities","new-activity":"activities",club:"clubs",invitations:"clubs"};
  if(key===(alias[page] || page)) a.setAttribute("aria-current","page");
  return a;
}
function navigation(ctx) {
  const destinationsForRole=destinations(ctx);
  const items=destinationsForRole.filter(key=>key!=="notifications");
  if(destinationsForRole.includes("notifications") || (["STUDENT","TEACHER"].includes(ctx.role) && !ctx.state)) {
    const bell=navLink("notifications",ctx);
    bell.id="workspace-notifications";
    bell.className="button button--quiet icon-button";
    bell.querySelector(".rail-label").className="sr-only";
    byId("identity").prepend(bell);
  }
  const mobile=document.querySelector(".mobile-destinations"), more=byId("more-links");
  const useMore=(ctx.role!=="TEACHER" && (ctx.role!=="STUDENT" || ctx.state)) && items.length>3;
  byId("desktop-destinations").replaceChildren(...items.map(key=>navLink(key,ctx)));
  mobile.replaceChildren(...(useMore?items.slice(0,3):items).map(key=>navLink(key,ctx)));
  more.replaceChildren(...(useMore?items.slice(3):[]).map(key=>navLink(key,ctx)));
  if(useMore) {
    const trigger=element("button","More","button button--secondary");
    trigger.dataset.openDialog="more-destinations"; trigger.setAttribute("aria-haspopup","dialog");
    if (more.querySelector("[aria-current]")) trigger.classList.add("contains-current");
    mobile.append(trigger);
  }
  mobile.hidden=false;
  const toggle=byId("rail-toggle");
  function compact(enabled) {
    root.classList.toggle("compact",enabled);
    toggle.setAttribute("aria-expanded",String(!enabled));
    toggle.setAttribute("aria-label",enabled?"Expand sidebar":"Collapse sidebar");
    toggle.title=toggle.getAttribute("aria-label");
  }
  try { compact(localStorage.getItem("clubos_compact_navigation")==="1"); } catch { compact(false); }
  toggle.onclick=()=>{
    compact(!root.classList.contains("compact"));
    try { localStorage.setItem("clubos_compact_navigation",root.classList.contains("compact")?"1":"0"); } catch { /* optional preference */ }
  };
}
function identity(ctx) {
  const profile=byId("identity");profile.hidden=false;
  if(!ctx.state) profile.querySelector(".popover").append(link("Settings",pageURL("settings"),"button button--quiet"));
  const details=profile.querySelector(".profile-details");
  details.replaceChildren(element("strong",ctx.name),element("p",readable(ctx.actualRole)));
  if(ctx.school) details.append(element("p",ctx.school));
  const avatar=profile.querySelector(".avatar");
  const initials=ctx.name.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join("");
  avatar.replaceChildren(element("span",initials,"identity-initials"));
  if (!ctx.state && ctx.role !== "PLATFORM_OWNER") void displayIdentityImage(avatar,profileImageURL);
  profile.querySelector(".profile-summary").textContent=ctx.name;
  document.querySelector("[data-school]").textContent=ctx.school || "ClubOS";
  if(ctx.year) { byId("current-year").hidden=false; byId("current-year").textContent=ctx.year.name; }
  profile.querySelector("[data-sign-out]").onclick=async event=>{
    const trigger=event.currentTarget;trigger.disabled=true;
    try { if(!await saveBeforeLeaving(trigger)) {trigger.disabled=false;return;} await signOut(); location.replace("/login"); }
    catch { byId("page-status").textContent="Sign out could not be confirmed. Try again."; trigger.disabled=false; }
  };
}
function banner(ctx) {
  if(!ctx.state) return;
  byId("live-banner").hidden=false;
  byId("represented").textContent=`Representing ${ctx.state.represented_name} · ${readable(ctx.role)}`;
  const deadline=performance.now()+Math.max(0,Date.parse(ctx.state.expires_at)-Date.parse(ctx.server_time));
  function tick() {
    const remaining=Math.max(0,Math.ceil((deadline-performance.now())/1000));
    byId("remaining").textContent=Math.floor(remaining/60)+":"+String(remaining%60).padStart(2,"0")+" remaining";
    if(!remaining) location.replace("/app?impersonation=expired");
  }
  tick(); setInterval(tick,1000);
  byId("end-session").onclick=async event=>{
    const trigger=event.currentTarget;trigger.disabled=true;
    try {
      await request("/admin/impersonation/end",{method:"POST",headers:{"Content-Type":"application/json"},
        body:JSON.stringify({impersonation_session_id:ctx.state.impersonation_session_id})});
      location.replace("/app");
    } catch(error) { byId("page-status").textContent=message(error)+" Refresh to check impersonation status."; trigger.disabled=false; }
  };
}
function impersonationPage() {
  const search=section("Find an account");
  search.append(byId("search-template").content.cloneNode(true));
  const reason=section("Reason for impersonation");reason.hidden=true;
  const form=formFor(reason,"Impersonation reason");
  const description=element("p"); form.append(description);
  const input=field(form,"reason","Reason (required)","textarea",{max:500});
  let selected;
  mountAccountSearch(byId("account-search-stage"),account=>{
    selected=account;
    description.textContent=account.name+" · "+account.role+" · "+account.username;
    search.hidden=true; reason.hidden=false; input.focus();
  },{fetchPage:authFetch, adapt:a=>({name:a.full_name,username:a.account_id,role:a.role,id:a.account_id})});
  form.append(button("Change account",()=>{reason.hidden=true;search.hidden=false;byId("account-search").focus();}));
  action(form,"Start impersonation",({reason})=>({
    url:"/admin/impersonation/start",body:{target_account_id:selected.id,reason:reason.trim()},replay:true,
    confirm:`Represent ${selected.name} (${selected.role}, ${selected.id}) for up to 15 minutes? Reason: ${reason}. Actions are attributed to you. ${selected.role==="TEACHER"?"Only authorized teacher reviews may be performed.":"Student access is read-only."}`,next:()=>"/app",
  }));
}
async function memberOverview(ctx) {
  const data=await request(withCursor(withCursor(ctx.prefix+"/dashboard","activities_after","activities_after"),"history_after","history_after"));
  paged(section(ctx.role==="STUDENT"?"My activity revisions":"Awaiting my review"), data.activity_revisions || data.pending_reviews, revisionRow,"activities_after");
  if(ctx.role==="TEACHER") paged(section("My review history"),data.review_history,(p,r)=>record(p,readable(r.decision),r.comments).append(link("View reviewed revision",pageURL("revision",{club:r.club_id,activity:r.activity_id,revision:r.revision_id}))),"history_after");
  if(page==="overview" && ctx.closure_teacher && ctx.year && !ctx.state) {
    const url="/academic-years/"+ctx.year.id+"/closure-request";
    const parent=section("Academic year closure");
    if(ctx.closure_requested) parent.append(element("p","Closure has been requested."));
    else action(formFor(parent,"Request closure"),"Request closure",()=>({url,replay:true,
      confirm:"Start the completion window for "+ctx.year.name+"?"}));
  }
  if(page==="overview") paged(section("Recent publications"),data.published_activities,(p,row)=>publication(p,row,!ctx.state));
}
async function yearsPage() {
  if(query.has("year")) return manageYear();
  const years=await request("/academic-years");
  paged(section("School academic years"),years,(p,y)=>{
    const row=record(p,y.name,[y.start_date,y.end_date,readable(y.status)].join(" · "));
    row.append(link("Manage year",pageURL("years",{year:y.id})));
  });
  const existing=await request("/academic-years/closure-teacher");
  const designate=section("Closure teacher");
  if (existing.teacher_account_id) {
    const current=element("p","A closure teacher is designated.");
    designate.append(current);
    void request("/workspace/teacher-options?"+new URLSearchParams({teacher_id:existing.teacher_account_id}))
      .then(({items})=>{ if (items[0]) current.textContent="Designated teacher · "+items[0].full_name; })
      .catch(()=>{});
  }
  const designation=formFor(designate,"Designate closure teacher");
  const picker=teacherPicker(designation);
  action(designation,"Designate teacher",()=>{
    const teacher=picker.requireSelection();
    if (teacher) return {url:"/academic-years/closure-teacher",method:"PUT",body:{teacher_account_id:teacher.id},
      confirm:"Designate "+teacher.full_name+" to request academic year closure?"};
  });
  if(years.some(year=>year.status==="ACTIVE")) return;
  const form=formFor(section("Create academic year"),"New academic year");
  field(form,"name","Year name","text",{max:50});field(form,"start_date","Start date","date");field(form,"end_date","End date","date");
  action(form,"Create academic year",data=>({url:"/academic-years",body:data,confirm:"Create "+data.name+" from "+data.start_date+" through "+data.end_date+"?",replay:true}));
}
async function publications(title,url,allowPreview=true) {
  const data=await request(withCursor(url));
  const panel=section(title);
  paged(panel,data,(parent,row)=>publication(parent,row,allowPreview));
  if(data.items.length && !data.next_cursor) panel.append(element("p","End of publications."));
}

let countVersion=0;
async function notificationBadge() {
  const bell=byId("workspace-notifications");
  if(!bell) return;
  try {
    const version=++countVersion;
    const count=await unreadCount();
    if (version!==countVersion) return;
    bell.querySelector(".unread-count")?.remove();
    bell.setAttribute("aria-label","Notifications");
    bell.title="Notifications";
    if (isCount(count) && count > 0) {
      bell.setAttribute("aria-label","Notifications, "+count+" unread");
      bell.title=bell.getAttribute("aria-label");
      bell.append(element("span",count>99?"99+":String(count),"unread-count"));
    }
  } catch { /* The inbox remains reachable and offers retry on failure. */ }
}
document.addEventListener("clubos-notification-read", notificationBadge);

async function render(ctx) {
  const allowed=destinations(ctx);
  if(!ctx.state) allowed.push("settings");
  if(ctx.role==="STUDENT") allowed.push("applications","activities","published");
  if(ctx.role==="STUDENT" && !ctx.state) allowed.push("new-activity","notifications");
  if(ctx.role==="TEACHER" && !ctx.state) allowed.push("notifications","invitations","published");
  if(!allowed.includes(({revision:"activities",club:"clubs"}[page] || page))) throw Object.assign(new Error(),{status:403});
  switch(page) {
    case "settings": return accountSettings();
    case "overview":
      if(ctx.role==="PLATFORM_OWNER") return platformOverview();
      if(ctx.role==="SCHOOL_ADMIN") return schoolOverview(ctx);
      return ctx.state ? memberOverview(ctx) : memberHome(ctx);
    case "new-activity": return newActivity();
    case "approvals": return approvalsPage();
    case "activities":
      if(ctx.role==="TEACHER") return teacherActivities(ctx);
      if(ctx.role==="STUDENT" && !ctx.state) {
        const summary=await request("/workspace/summary");
        const actions=element("div",null,"actions");
        if(summary.writable && summary.totals.represented_clubs)
          actions.append(link("+ New activity",pageURL("new-activity"),"button button--primary"));
        byId("page-body").append(actions);
      }
      return memberOverview(ctx);
    case "club": return clubPage(ctx);
    case "clubs": return clubsPage(ctx);
    case "revision": return revisionPage(ctx);
    case "applications": return applicationsPage(ctx);
    case "teacher-assistance": return teacherAssistancePage();
    case "invitations":
      if (ctx.role==="TEACHER" && !ctx.state) {
        location.replace(pageURL("clubs",{...Object.fromEntries(query),view:"invitations"}));
        return;
      }
      return invitationsPage();
    case "published": return publications("Current publications",ctx.state?ctx.prefix+"/published-activities/page":"/activities/published/page",!ctx.state);
    case "years": return yearsPage();
    case "history":
      if(query.has("year")) return publications("Historical publications","/academic-years/"+identifier("year")+"/published-activities");
      return paged(section("Past academic years"),await request(withCursor("/academic-years/history")),(p,y)=>record(p,y.name,readable(y.status)).append(link("Browse activities",pageURL("history",{year:y.id}))));
    case "impersonation": return impersonationPage();
    case "notifications": return notificationInbox();
  }
}
function expired() { location.replace("/login?expired=1"); }
window.addEventListener("clubos-session-expired",expired);
window.addEventListener("pageshow",event=>{if(event.persisted) location.reload();});
async function start() {
  const content=byId("page-body"),status=byId("page-status"),loading=byId("loading");
  content.replaceChildren();status.textContent="";loading.hidden=false;
  try {
    const data=await request("/workspace/context");
    const state=data.impersonation?.active ? data.impersonation : null;
    const ctx={...data,actualRole:data.role,role:state?.represented_role || data.role,state,prefix:state?"/admin/impersonation":""};
    navigation(ctx); identity(ctx); banner(ctx); void notificationBadge(); await render(ctx);
    if (query.get("impersonation")==="expired") status.textContent="The impersonation session ended. Any open review was closed.";
    if (!ctx.state && page!=="invitations") {
      void acknowledgeOpenedNotification().catch(error=>{
        status.textContent="Could not mark the notification as read. "+message(error);
      });
    }
  } catch(error) {
    if(error.status===401) { expired(); return; }
    content.replaceChildren();status.textContent=message(error);
    if(![403,404].includes(error.status)) content.append(button("Retry loading",()=>location.reload()));
  } finally {loading.hidden=true;}
}
start();
