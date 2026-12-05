import {element, section, link, pageURL, request, paged, action, formFor} from "../core/workspace-ui.js";
import {metrics, clubCard} from "../components/workspace-cards.js";
import {publication, revisionRow} from "./workspace-records.js";
import {notificationRows} from "./workspace-overview.js";

export async function memberHome(ctx) {
  const cursor=new URLSearchParams(location.search).get("after");
  const [summary, clubs, dashboard, notices] = await Promise.all([
    request("/workspace/summary"), request("/workspace/school-clubs?own_only=true"+(cursor?"&after="+encodeURIComponent(cursor):"")),
    request("/dashboard"), request("/notifications?limit=5"),
  ]);
  const root = document.getElementById("page-body");
  const intro = element("div", null, "section-heading");
  intro.append(element("p", "Welcome, " + ctx.name.split(" ")[0] + "."));
  if (ctx.role === "STUDENT" && !ctx.state && summary.writable && summary.totals.represented_clubs)
    intro.append(link("+ New activity", pageURL("new-activity"), "button button--primary"));
  root.append(intro);
  metrics(root, [["Your clubs",summary.totals.represented_clubs],["School clubs",summary.totals.active_clubs],
    ["Awaiting review",summary.totals.pending_reviews],["Published activities",summary.totals.published]]);
  const grid = element("div", null, "workspace-grid"); root.append(grid);
  const own = section("Clubs you represent", grid);
  const cards = element("div",null,"club-grid"); own.append(cards);
  paged(cards, clubs, (parent, club) => clubCard(parent, {...club,role:ctx.role+"_REP"}, {manage:true}));
  const attention = section(ctx.role === "TEACHER" ? "Ready for your review" : "Needs attention", grid);
  if (ctx.role === "TEACHER") {
    paged(attention, {items:dashboard.pending_reviews.items.slice(0,4)}, revisionRow);
    attention.append(link("All reviews",pageURL("activities")));
  } else notificationRows(attention, notices.items);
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
  paged(recent, {items:dashboard.published_activities.slice(0,3)}, publication);
  recent.append(link("Explore published activities",pageURL("published")));
  if(ctx.role==="STUDENT"){
    const actions=element("div",null,"actions"); intro.append(actions);
    actions.append(link("Explore clubs",pageURL("clubs",{view:"explore"})));
    if(summary.writable && !ctx.state) actions.append(link("Register club",pageURL("clubs",{view:"register"})),
      link("Become a representative",pageURL("clubs",{view:"represent"})));
  }
}
