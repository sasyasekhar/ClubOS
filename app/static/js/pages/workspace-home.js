import {button, element, section, link, message, pageURL, request, paged, action, formFor} from "../core/workspace-ui.js";
import {metrics, clubCard, icon} from "../components/workspace-cards.js";
import {publication, revisionRow} from "./workspace-records.js";
import {notificationRows} from "./workspace-overview.js";

export async function memberHome(ctx) {
  const cursor=new URLSearchParams(location.search).get("after");
  const student = ctx.role === "STUDENT";
  const requests = [
    request("/workspace/summary"),
    request("/workspace/school-clubs?own_only=true"+(cursor?"&after="+encodeURIComponent(cursor):"")),
    request("/dashboard"),
    request("/notifications?limit=5"),
  ];
  const results = student
    ? await Promise.allSettled(requests)
    : (await Promise.all(requests)).map(value => ({value}));
  const [summary, clubs, dashboard, notices] = results.map(result => result.value);
  function showFailure(parent, result, label) {
    const status = element("p", label + " " + message(result.reason));
    status.setAttribute("role", "status");
    parent.append(status);
  }
  const root = document.getElementById("page-body");
  const intro = element("div", null, "section-heading");
  intro.append(element("p", "Welcome, " + ctx.name.split(" ")[0] + "."));
  root.append(intro);
  if (student) {
    const actions = element("div", null, "actions");
    function quickAction(label, symbol, destination, params = {}, primary = false) {
      const shortcut = link(null, pageURL(destination, params), "button button--" + (primary ? "primary" : "secondary"));
      shortcut.append(icon(symbol), element("span", label));
      actions.append(shortcut);
    }
    const canCreate = summary?.writable && summary.totals.represented_clubs > 0;
    if (canCreate) quickAction("New activity", "forms", "new-activity", {}, true);
    quickAction("Explore clubs", "search", "clubs", {view: "explore"});
    if (summary?.writable) {
      quickAction("Register club", "school", "clubs", {view: "register"}, !canCreate);
      quickAction("Become a representative", "users", "clubs", {view: "represent"});
    }
    intro.append(actions);
  }
  if (summary) {
    const totals = summary.totals;
    const counts = [["School clubs", totals.active_clubs], ["Awaiting review", totals.pending_reviews],
      ["Published activities", totals.published]];
    if (!student || totals.represented_clubs > 0) counts.unshift(["Your clubs", totals.represented_clubs]);
    metrics(root, counts);
  } else showFailure(root, results[0], "School totals could not be loaded.");

  const grid = element("div", null, "workspace-grid");
  root.append(grid);
  if (!student || !clubs || clubs.items.length > 0) {
    const own = section("Clubs you represent", grid);
    if (clubs) {
      const cards = element("div", null, "club-grid");
      own.append(cards);
      paged(cards, clubs, (parent, club) => clubCard(parent, {...club,role:ctx.role+"_REP"}, {manage:true}));
    } else showFailure(own, results[1], "Represented clubs could not be loaded.");
  }
  const attention = section(student ? "Needs attention" : "Ready for your review", grid);
  if (!student) {
    paged(attention, {items:dashboard.pending_reviews.items.slice(0,4)}, revisionRow);
    attention.append(link("All reviews",pageURL("activities")));
  } else if (notices) notificationRows(attention, notices.items);
  else showFailure(attention, results[3], "Notifications could not be loaded.");
  if(ctx.role==="TEACHER"){
    const queue=section("Invitations and recent decisions");
    queue.append(link(dashboard.teacher_invitations.items.length+" pending invitations",pageURL("invitations")));
    for(const item of dashboard.review_history.items.slice(0,3))
      queue.append(element("p",item.decision.toLowerCase().replaceAll("_"," ")+" · "+new Date(item.reviewed_at).toLocaleDateString()));
    if(summary.deadline) queue.append(element("p","Completion deadline · "+new Date(summary.deadline).toLocaleString()));
    if(ctx.closure_teacher && ctx.year){
      if(ctx.closure_requested) queue.append(element("p","Academic year closure requested."));
      else action(formFor(queue,"Request closure"),"Request closure",()=>({url:"/academic-years/"+ctx.year.id+"/closure-request",replay:true,confirm:"Start the seven-day completion window?"}));
    }
  }
  const recent = section("Around your school");
  if (dashboard) {
    const awaiting=new Set(dashboard.pending_reviews?.items.map(row=>row.activity_id));
    paged(recent,{items:dashboard.published_activities.filter(row=>!awaiting.has(row.activity_id)).slice(0,3)},publication);
  }
  else showFailure(recent, results[2], "Recent publications could not be loaded.");
  recent.append(link("Explore published activities",pageURL("published")));
  if (results.some(result => result.status === "rejected"))
    root.append(button("Retry overview", () => location.reload()));
}
