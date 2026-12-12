import { closeDialog } from "../core/layout.js";
import { action, button, byId, countLabel, element, field, formFor, message, request, section } from "../core/workspace-ui.js";
import { badge, clubSymbol, dateLabel, icon } from "../components/workspace-cards.js";
import { successFeedback } from "../components/success-feedback.js";
import { dialogLoading, workspaceDialog } from "../components/workspace-dialog.js";
import { activityDetails, publishedVersion, revisionURL } from "./workspace-activity-details.js";

function submissionTypes(row) {
  const types = element("div", null, "teacher-submission-types");
  if (row.current_publication_id) types.append(element("span", "Published activity update", "status-pill submission-update"));
  if (row.is_resubmission) types.append(element("span", "Resubmitted", "status-pill submission-resubmitted"));
  if (!types.childElementCount) types.append(element("span", "New submission", "status-pill submission-new"));
  return types;
}

const onBehalf = "Reviewed by School Admin on your behalf.";
const dateTime = value => value ? new Date(value).toLocaleDateString(undefined, {dateStyle:"medium"}) : "";
const outcomes = {APPROVED:"Activity approved", CHANGES_REQUESTED:"Changes requested", REJECTED:"Activity rejected"};

function reviewError(error, ctx) {
  if (error.detail?.code === "ACADEMIC_YEAR_COMPLETION_WINDOW_ENDED") return "The academic-year completion window has ended.";
  if (ctx.state && [401,403,409].includes(error.status) && /impersonation/i.test(String(error.detail))) {
    return "The impersonation session ended. This review could not be submitted.";
  }
  if (error.status === 409) return "This submission has changed or has already been reviewed. Refresh the queue to check its status.";
}

function reviewActions(parent, row, url, ctx, complete) {
  const bar = element("div", null, "teacher-review-actions");
  const explanation = element("div");
  parent.append(bar, explanation);
  const operation = (decision, comments) => ({
    url:url+"/review",
    body:{decision, ...(comments && {comments}), ...(ctx.state && {impersonation_session_id:ctx.state.impersonation_session_id})},
    replay:true, errorMessage:error=>reviewError(error,ctx), complete:()=>complete(decision),
    confirm:{
      APPROVED:"Approve and publish “"+row.title+"”?",
      CHANGES_REQUESTED:"Send this feedback for “"+row.title+"”?",
      REJECTED:"Reject “"+row.title+"”?",
    }[decision],
  });
  action(formFor(bar,"Approve this submission"),"Approve activity",()=>operation("APPROVED"));
  const more = element("details",null,"disclosure teacher-more-actions");
  const summary = element("summary","More actions","button button--secondary");
  summary.append(icon("chevron"));
  const menu = element("div",null,"flow teacher-review-menu");
  more.append(summary,menu);
  more.addEventListener("keydown",event=>{
    if (event.key!=="Escape" || !more.open) return;
    event.preventDefault();
    event.stopPropagation();
    more.open=false;
    summary.focus();
  });
  bar.append(more);
  menu.append(
    button("Request changes",()=>showExplanation("CHANGES_REQUESTED"),"button button--quiet teacher-request-changes"),
    button("Reject activity",()=>showExplanation("REJECTED"),"button button--quiet teacher-reject"),
  );
  function showExplanation(decision) {
    more.open=false;
    explanation.replaceChildren();
    const rejecting=decision==="REJECTED";
    const label=rejecting ? "Reject activity" : "Request changes";
    const form=formFor(explanation,label);
    const input=field(form,"comments","Explanation","textarea",{optional:true,max:5000});
    input.setAttribute("aria-required","true");
    const error=element("p",null,"feedback");
    error.id=input.id+"-feedback";
    error.dataset.tone="danger";
    error.setAttribute("role","status");
    input.setAttribute("aria-describedby",error.id);
    input.after(error);
    input.addEventListener("input",()=>{
      input.removeAttribute("aria-invalid");
      error.textContent="";
    });
    action(form,label,({comments})=>{
      if (comments.trim()) return operation(decision,comments.trim());
      error.textContent=rejecting ? "Explain why you are rejecting this activity." : "Explain what the student needs to change.";
      input.setAttribute("aria-invalid","true");
      input.focus();
    });
    form.querySelector("button[type=submit]").className=rejecting ? "button button--danger" : "button teacher-request-changes";
    input.focus();
  }
}

export function teacherReviewDialog(trigger, row, ctx, complete) {
  const dialog=workspaceDialog(trigger,row.title,async (content,signal)=>{
    const url=ctx.prefix+revisionURL(row);
    const loading=dialogLoading(content);
    const detail=await request(url);
    if (signal.aborted) return;
    loading.remove();
    if (detail.status!=="PENDING") {
      content.append(element("p","This submission has already been reviewed. Refresh the queue to see its current status.","feedback"));
      return;
    }
    content.append(submissionTypes(detail));
    if (detail.student_representative) content.append(element("p","Student representative · "+detail.student_representative,"record-meta"));
    activityDetails(content,detail,url,signal);
    if (detail.previous_feedback) {
      const feedback=element("section",null,"teacher-previous-feedback");
      feedback.append(element("h3","Previous feedback"),element("p",detail.previous_feedback));
      content.append(feedback);
    }
    if (detail.current_publication_id) publishedVersion(content,{...row,...detail},signal,ctx.prefix);
    reviewActions(content,row,url,ctx,decision=>{
      if (!signal.aborted && dialog.open) closeDialog(dialog);
      complete(decision,outcomes[decision]);
    });
  });
  dialog.classList.add("clubs-workflow-dialog");
}

function historyDialog(trigger, row, ctx) {
  const dialog=workspaceDialog(trigger,row.title || "Reviewed activity",async (content,signal)=>{
    content.append(badge(row.decision),element("p",row.club_name+" · "+dateTime(row.reviewed_at),"record-meta"));
    if (row.review_mode==="IMPERSONATION") content.append(element("p",onBehalf,"record-meta"));
    if (row.comments) {
      content.append(element("h3","Review explanation"),element("p",row.comments,"activity-description"));
    }
    if (row.can_view_revision && row.title) {
      const url=ctx.prefix+revisionURL(row);
      try {
        const detail=await request(url);
        if (signal.aborted) return;
        if (detail.title) {
          activityDetails(content,{...detail,club_name:null},url,signal);
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        if (![403,404,410].includes(error.status)) {
          content.append(element("p",message(error),"feedback"));
          return;
        }
      }
    }
    if (!signal.aborted) content.append(element("p","Revision content is unavailable.","record-meta"));
  });
  dialog.classList.add("clubs-workflow-dialog");
}

function teacherRow(parent,row,meta,status,control) {
  const item=element("article",null,"compact-row teacher-work-row");
  const copy=element("div",null,"row-content");
  copy.append(element("h3",row.title || "Reviewed activity"),element("p",meta,"record-meta"));
  if (row.review_mode==="IMPERSONATION") copy.append(element("p",onBehalf,"record-meta"));
  if (status) copy.append(status);
  control.setAttribute("aria-haspopup","dialog");
  item.append(clubSymbol(row),copy,control);
  parent.append(item);
  return item;
}

export async function teacherActivities(ctx) {
  const root=byId("page-body");
  const feedback=successFeedback();
  root.append(feedback.region);
  const pending=section("Awaiting review",root);
  const title=pending.querySelector("h2");
  title.tabIndex=-1;
  title.classList.add("has-activity-count");
  const count=element("span",null,"activity-count");
  title.append(count);
  const history=section("My review history",root);
  const url=(ctx.prefix || "/workspace")+"/teacher-activities";
  const groups={};
  let generation=0;
  for (const [key,panel,moreText,empty] of [
    ["pending",pending,"Show more pending","You’re all caught up. No activities are awaiting review."],
    ["history",history,"Show more","Your completed reviews will appear here."],
  ]) {
    panel.classList.add("teacher-work-panel");
    const list=element("div",null,"flow");
    const status=element("p",null,"feedback");
    status.setAttribute("role","status");
    const group=groups[key]={list,status,empty,seen:new Set(),cursor:null};
    const more=group.more=button(moreText,async ()=>{
      const ticket=generation;
      more.disabled=true;
      status.textContent="Loading…";
      try {
        const params=key==="pending" ? {pending_after:group.cursor} : group.cursor;
        const data=await request(url+"?"+new URLSearchParams(params));
        if (ticket!==generation) return;
        render(key,data[key],false);
        if (key==="pending") updateCount(data);
      } catch(error) {
        if (ticket===generation) status.textContent=message(error);
      } finally {more.disabled=false;}
    });
    more.hidden=true;
    panel.append(list,more,status);
  }

  function updateCount(data) {
    count.textContent=countLabel(data.pending_count,"activity","activities");
    count.hidden=!count.textContent;
  }
  function render(key,page,reset) {
    const group=groups[key];
    if (reset) {
      group.list.replaceChildren();
      group.seen.clear();
    }
    for (const row of page.items) {
      const id=key==="pending" ? row.activity_id : row.review_id;
      if (group.seen.has(id)) continue;
      group.seen.add(id);
      const isPending=key==="pending";
      const when=dateTime(isPending ? row.submitted_at : row.reviewed_at);
      const control=button(isPending ? "Review" : "View details",event=>{
        if (isPending) teacherReviewDialog(event.currentTarget,row,ctx,(_decision,copy)=>void completed(item,copy));
        else historyDialog(event.currentTarget,row,ctx);
      },"button button--secondary");
      const item=teacherRow(group.list,row,[row.club_name,when].filter(Boolean).join(" · "),
        isPending ? submissionTypes(row) : badge(row.decision),control);
    }
    group.cursor=page.next_cursor;
    group.more.hidden=!group.cursor;
    group.status.textContent=group.seen.size ? "" : group.empty;
  }
  async function refresh() {
    const ticket=++generation;
    const data=await request(url);
    if (ticket!==generation) return;
    updateCount(data);
    render("pending",data.pending,true);
    render("history",data.history,true);
  }
  const retry=button("Refresh review queue",()=>void refresh().then(()=>{retry.hidden=true;}).catch(error=>{
    groups.pending.status.textContent=message(error);
  }));
  retry.hidden=true;
  pending.append(retry);
  async function completed(item,copy) {
    const scroll=window.scrollY;
    item.remove();
    title.focus({preventScroll:true});
    feedback.show(copy);
    try {
      await refresh();
      retry.hidden=true;
    } catch (error) {
      groups.pending.status.textContent="Review saved. The queue could not refresh. "+message(error);
      retry.hidden=false;
    }
    window.scrollTo({top:scroll,behavior:"instant"});
  }
  await refresh();
}
