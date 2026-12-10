import { activityAttachments } from "../components/activity-attachments.js";
import { closeDialog } from "../core/layout.js";
import { chooseClubAppearance } from "../components/club-appearance.js";
import { editClubDialog } from "../components/club-edit.js";
import { successFeedback } from "../components/success-feedback.js";
import { dialogLoading, workspaceDialog } from "../components/workspace-dialog.js";
import { correctionModal } from "./workspace-approvals.js";
import { publicationDialog, revisionURL } from "./workspace-activity-details.js";
import { activityEditor } from "./activity-editor.js";
import { draftList, openActivityDraft, showCreatedDraft } from "./club-drafts.js";
import {applyStatusStyle, badge, clubCard, clubSymbol, disclosure, icon, dateLabel} from "../components/workspace-cards.js";
import { authFetch } from "../session.js";
import { action, ask, button, countLabel, element, field, formFor, link, message, paged, pageURL, query, readable, record, request, section } from "../core/workspace-ui.js";

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function identifier(key) {
  const id = query.get(key);
  if (!idPattern.test(id || "")) throw Object.assign(new Error(), {status:404});
  return id;
}
export function withCursor(url, name = "after", apiName = "after") {
  const cursor = query.get(name);
  return cursor ? url + (url.includes("?") ? "&" : "?") + new URLSearchParams({[apiName]:cursor}) : url;
}
const revisionLink = (club, data) => pageURL("revision",{club,activity:data.activity_id,revision:data.revision_id});
export function publication(parent, row, allowPreview = true) {
  const item=record(parent,row.title,[row.club_name,row.activity_date,row.category,row.description].filter(Boolean).join(" · "));
  const heading=item.querySelector("h3");
  heading.classList.add("club-identity-heading");
  heading.prepend(clubSymbol(row));
  if (allowPreview) item.append(button("View details",event=>publicationDialog(event.currentTarget,row),"button button--quiet"));
}
export function revisionRow(parent,row) {
  const card=element("article",null,"compact-row");
  const content=element("div",null,"row-content");
  content.append(element("h3",row.title || "Untitled draft"),
    element("p",[row.club_name,dateLabel(row.submitted_at || row.activity_date)].filter(Boolean).join(" · ")));
  card.append(clubSymbol(row),content,badge(row.status),link("View revision",revisionLink(row.club_id,row),"button button--secondary"));
  parent.append(card);
}

function review(parent, url, name, selected = "APPROVED", extra = {}, allowDecision = () => true) {
  const form = formFor(parent,"Review " + name);
  const decision = field(form,"decision","Decision","select",{choices:[
    [selected,selected === "SELECTED" ? "Select representative" : "Approve"],["CHANGES_REQUESTED","Request changes"],["REJECTED","Reject"],
  ].filter(([value])=>allowDecision(value))});
  const comments = field(form,"comments","Explanation","textarea",{optional:true,max:5000});
  const explanationError = element("p", null, "feedback");
  explanationError.id = comments.id + "-error";
  explanationError.dataset.tone = "danger";
  explanationError.setAttribute("role", "status");
  comments.setAttribute("aria-describedby", explanationError.id);
  form.append(explanationError);

  const needsExplanation = () => ["REJECTED", "CHANGES_REQUESTED"].includes(decision.value);
  function clearExplanationError() {
    comments.removeAttribute("aria-invalid");
    explanationError.textContent = "";
  }
  decision.addEventListener("change", () => {
    comments.setAttribute("aria-required", String(needsExplanation()));
    clearExplanationError();
  });
  function showExplanation() {
    comments.closest(".field").hidden=!needsExplanation();
    explanationError.hidden=!needsExplanation();
  }
  decision.addEventListener("change",showExplanation); showExplanation();
  comments.addEventListener("input", clearExplanationError);
  action(form, "Submit review", data => {
    if (needsExplanation() && !data.comments.trim()) {
      explanationError.textContent = decision.value === "CHANGES_REQUESTED"
        ? "Explain what the student needs to change."
        : "Explain why you are rejecting this request.";
      comments.setAttribute("aria-invalid", "true");
      comments.focus();
      return;
    }
    return {url, body:{...data,...extra}, replay:true,
      confirm:`Submit “${readable(data.decision)}” for ${name}? ${data.comments}`};
  });
}
function activityForm(parent, url, club, data = {}, mode = "create", complete) {
  if(mode==="create" || mode==="edit") return activityEditor(parent,club,data);
  const label = {create:"Create draft",edit:"Save draft",correct:"Create corrected draft",replace:"Create replacement draft"}[mode];
  const form = formFor(parent,label);
  for (const [name,title,type,min,max] of [
    ["title","Title","text",2,200],["description","Description","textarea",1,10000],
    ["activity_date","Activity date","date"],["category","Category (optional)","text",2,100],
  ]) field(form,name,title,type,{value:data[name],min,max,optional:name==="category"});
  action(form,label, values => ({url,body:{...values,category:values.category.trim() || null},method:mode==="edit"?"PUT":"POST",
    replay:mode!=="edit",next:result=>revisionLink(club,result),complete}));
}
function mutation(parent,label,operation) {
  action(formFor(parent,label),label,() => operation);
}
function previousVersion(parent, base, club, complete, signal) {
  const status=element("p",null,"feedback");
  status.setAttribute("role","status");
  const trigger=button("Preview previous version",async ()=>{
    trigger.disabled=true;
    status.textContent="Loading previous version…";
    try {
      const prior=await request(base+"/previous-version");
      if (signal?.aborted) return;
      status.textContent="";
      record(parent,prior.title,[prior.activity_date,prior.description,prior.category,
        "Recovery deadline " + new Date(prior.recovery_expires_at).toLocaleString(),
        ...prior.attachments.map(file=>file.file_name),
        prior.unavailable_attachment_count ? `${prior.unavailable_attachment_count} unavailable attachments` : ""].filter(Boolean).join("\n"));
      mutation(parent,"Restore as draft",{url:base+"/restore-previous-version",body:{expected_revision_id:prior.revision_id},
        replay:true,confirm:`Restore revision ${prior.revision_number} of “${prior.title}” as a new draft? The current publication stays available.`,
        next:result=>revisionLink(club,result),complete:complete && (result=>complete(result,prior))});
      trigger.remove();
    } catch(error) {
      if (signal?.aborted) return;
      status.textContent=error.status===404 ? "No previous version is available." : message(error);
      trigger.disabled=false;
    }
  });
  parent.append(trigger,status);
}
export async function revisionPage(ctx) {
  const club=identifier("club"), activity=identifier("activity"), revision=identifier("revision");
  const base = ctx.prefix + "/clubs/" + club + "/activities/" + activity;
  const url = base + "/revisions/" + revision;
  const data = await request(withCursor(withCursor(url,"attachments_after","attachments_after"),"reviews_after","reviews_after"));
  const detail = section(data.title || "Revision");
  record(detail,`Revision ${data.revision_number} · ${readable(data.status)}`,[data.description,data.activity_date,data.category].filter(Boolean).join("\n"));
  if (!ctx.state) {
    activityAttachments(detail,data.attachments.items,url);
    if (data.attachments.next_cursor) {
      const params=new URLSearchParams(location.search);
      params.set("attachments_after",data.attachments.next_cursor);
      detail.append(link("Next page of attachments",location.pathname+"?"+params,"button button--secondary"));
    }
  }
  else if (data.attachments.items.length) paged(section("Attachments"),data.attachments,(parent,file) => {
    const feedback = element("p"); feedback.setAttribute("role","status");
    parent.append(button(file.file_name,async () => {
      try {
        const response = await authFetch(url+"/attachments/"+file.id);
        if (!response.ok) throw Object.assign(new Error(),{status:response.status});
        const object = URL.createObjectURL(await response.blob());
        const download = link(file.file_name,object); download.download = file.file_name; download.click();
        setTimeout(()=>URL.revokeObjectURL(object),30000);
      } catch (error) { feedback.textContent = message(error); }
    }),feedback);
  },"attachments_after");
  paged(section("Review history"),data.reviews,(parent,row)=>record(parent,readable(row.decision),row.comments),"reviews_after");
  if (ctx.role==="TEACHER" && data.status==="PENDING") {
    review(section("Teacher review"),url+"/review",data.title,"APPROVED",
      ctx.state ? {impersonation_session_id:ctx.state.impersonation_session_id} : {});
  }
  if (ctx.state || ctx.role !== "STUDENT") return;
  if (data.status==="DRAFT") {
    const editor = section("Edit activity");
    activityForm(editor,url,club,data,"edit");
    if (query.get("edit") === "1") editor.querySelector("input").focus();
    const form = formFor(section("Optional attachment"),"Upload attachment");
    field(form,"file","File (PDF, PNG or JPEG)","file").accept=".pdf,.png,.jpg,.jpeg";
    action(form,"Upload attachment",() => ({url:url+"/attachments",body:new FormData(form),replay:true}));

  } else if (data.status==="CHANGES_REQUESTED" || data.is_published) {
    const mode = data.is_published ? "replace" : "correct";
    const editor = section(data.is_published ? "Prepare a replacement" : "Correct this activity");
    activityForm(editor,url+"/"+mode,club,data,mode);
    if (query.get("edit") === "1") {
      editor.querySelector("input").focus();
      editor.scrollIntoView({block:"start"});
    }
  }
  if (data.is_published) {
    const previous = section("Previous published version");
    previousVersion(previous,base,club);
  }
}

export function teacherPicker(form) {
  const search=field(form,"teacher-search","Find a teacher by name","search",{optional:true,max:100});
  const teacher=field(form,"teacher_account_id","Teacher","select",{choices:[]});
  const status=element("p"); status.setAttribute("role","status"); form.append(status);
  let timer, version=0, cursor=null;
  const more=button("More teachers",()=>load(version,cursor));
  form.insertBefore(more,status); more.hidden=true;
  async function load(ticket,after=null) {
    more.disabled=true;
    try {
      const params=new URLSearchParams({q:search.value.trim()});
      if (after) params.set("after",after);
      const data=await request("/workspace/teacher-options?"+params);
      if(ticket!==version) return;
      for(const t of data.items) {
        if (!Array.from(teacher.options).some(option=>option.value===t.id))
          teacher.add(new Option(t.full_name+" · "+t.id.slice(0,8),t.id));
      }
      cursor=data.next_cursor; more.hidden=!cursor; status.textContent=data.items.length ? "Choose a teacher from the results." : "No teachers found.";
    } catch(error) { if(ticket===version) status.textContent=message(error)+" Search again to retry."; }
    finally { if(ticket===version) more.disabled=false; }
  }
  search.addEventListener("input",()=>{
    const selected=teacher.value ? teacher.selectedOptions[0] : null;
    const ticket=++version; clearTimeout(timer); teacher.length=1; more.hidden=true; status.textContent="";
    if (selected) {teacher.add(selected); teacher.value=selected.value;}
    timer=setTimeout(()=>load(ticket),250);
  });
  void load(version);
  return teacher;
}
function clubForm(parent, existing, complete) {
  const form=formFor(parent,"Club request");
  const name = field(form,"name","Club name","text",{min:2,max:150,value:existing?.name});
  let appearance;
  if (!existing) {
    const choices = element("div",null,"actions appearance-trigger");
    const preview = clubSymbol({});
    const customize = button("Customize club appearance",event=>{
      chooseClubAppearance(event.currentTarget,{...appearance,name:name.value}, selection=>{
        appearance=selection;
        choices.firstElementChild.replaceWith(clubSymbol(selection));
        form.dispatchEvent(new Event("input",{bubbles:true}));
      });
    });
    customize.setAttribute("aria-haspopup","dialog");
    choices.append(preview,customize);
    form.append(choices);
  }
  field(form,"description","Description (optional)","textarea",{optional:true,max:5000,value:existing?.description});
  field(form,"category","Club category","text",{min:2,max:100,value:existing?.category});
  const mode=field(form,"teacher_mode","Teacher support","select",{choices:[["choose","Choose a teacher"],["request","Request a teacher"]],value:"choose"});
  const picker=element("div",null,"flow"); form.append(picker);
  const teacher=teacherPicker(picker);
  const teacherError=element("p",null,"feedback");
  teacherError.id=teacher.id+"-error";
  teacherError.dataset.tone="danger";
  teacherError.setAttribute("role","status");
  teacher.setAttribute("aria-describedby",teacherError.id);
  teacher.closest(".field").append(teacherError);
  teacher.required=false;
  form.noValidate=true;
  let previousTeacher="", selectionVersion=0;
  function syncMode() {
    picker.hidden=teacher.disabled=mode.value==="request";
    teacher.setAttribute("aria-required",String(mode.value==="choose"));
    teacher.removeAttribute("aria-invalid");
    mode.removeAttribute("aria-invalid");
    teacherError.textContent="";
  }
  syncMode();
  teacher.addEventListener("change",()=>{
    selectionVersion++;
    previousTeacher=teacher.value;
    if (teacher.value) mode.value="choose";
    syncMode();
  });
  mode.addEventListener("change",async ()=>{
    const version=++selectionVersion;
    if (mode.value==="request") {
      if (teacher.value) previousTeacher=teacher.value;
      teacher.value="";
    }
    syncMode();
    if (mode.value!=="choose" || teacher.value || !previousTeacher) return;
    const candidate=previousTeacher;
    try {
      const {items}=await request("/workspace/teacher-options?"+new URLSearchParams({teacher_id:candidate}));
      if (version!==selectionVersion) return;
      const selected=items.find(option=>option.id===candidate);
      if (!selected) {
        Array.from(teacher.options).find(option=>option.value===candidate)?.remove();
        previousTeacher="";
        return;
      }
      if (!Array.from(teacher.options).some(option=>option.value===selected.id))
        teacher.add(new Option(selected.full_name+" · "+selected.id.slice(0,8),selected.id));
      teacher.value=selected.id;
      syncMode();
    } catch { /* An unverified selection must be chosen again. */ }
  });
  action(form,existing?"Resubmit club":"Request club", data=>{
    if (!form.reportValidity()) return;
    if (mode.value==="choose" && !teacher.value) {
      teacherError.textContent="Choose a teacher, or request help from your School Admin.";
      teacher.setAttribute("aria-invalid","true");
      teacher.focus();
      return;
    }
    return {
    url:existing?"/clubs/"+existing.club_id+"/resubmit":"/clubs",
    body:{name:data.name,description:data.description,category:data.category,teacher_account_id:mode.value==="choose"?data.teacher_account_id:null,request_teacher:mode.value==="request",...(appearance && {appearance})},
    confirm:mode.value==="request"?`Request “${data.name}” and ask the administrator to find a teacher?`:`Submit “${data.name}” with ${teacher.selectedOptions[0].text} as the invited teacher?`,replay:true,
    next:r=>pageURL("club",{club:r.id}),complete,
    };
  });
  return form;
}
function clubLink(club, label = "View", style = "button button--secondary") {
  const view = link(label,pageURL("club",{club:club.id}),style);
  if (label === "View") view.setAttribute("aria-label","View " + club.name);
  return view;
}

function compactClub(parent, club) {
  const row = element("article",null,"compact-row");
  const info = element("div",null,"row-content");
  const category = element("p",club.category,"directory-category");
  info.append(element("h3",club.name),category);
  row.classList.add("directory-club");
  row.append(clubSymbol({...club,club_id:club.id}),info,clubLink(club));
  parent.append(row);
}

function showRepresentedClubs(trigger, first) {
  workspaceDialog(trigger, "Your clubs", (content, signal) => {
    if (!first.items.length) {
      content.append(element("p","You do not currently represent any clubs."));
      return;
    }
    const list = element("div",null,"record-list");
    let cursor = first.next_cursor;
    const status = element("p",null,"feedback");
    status.setAttribute("role","status");
    const more = button("Load more clubs", async () => {
      more.disabled = true;
      try {
        const next = await request("/workspace/school-clubs?own_only=true&after="+encodeURIComponent(cursor));
        if (signal.aborted) return;
        next.items.forEach(club => compactClub(list,club));
        cursor = next.next_cursor;
        more.hidden = !cursor;
      } catch (error) { status.textContent = message(error); }
      finally { more.disabled = false; }
    });
    first.items.forEach(club => compactClub(list,club));
    more.hidden = !cursor;
    content.append(list,more,status);
  });
}

function pencil(label, target) {
  const style = "button button--quiet icon-button contextual-edit";
  const control = typeof target === "string" ? link(null,target,style) : button(null,target,style);
  control.title = label;
  control.setAttribute("aria-label",label);
  control.append(icon("pencil"));
  return control;
}

function activityPreview(parent, row, options = {}) {
  const card = element("article",null,options.showClub ? "activity-preview recent-activity" : "activity-preview");
  const heading = element("div",null,"section-heading");
  const title = element("div",null,"flow activity-title");
  const activityHeading = element("div",null,"contextual-heading");
  activityHeading.append(element("h3",row.title || "Untitled draft"));
  if (row.edit_revision_id || row.can_replace) {
    let target = row.status === "CHANGES_REQUESTED"
      ? event => correctionModal(event.currentTarget,row)
      : pageURL("revision", {club:row.club_id,activity:row.activity_id,revision:row.edit_revision_id || row.revision_id,
                            edit:"1"});
    if (options.refreshDrafts && row.status !== "CHANGES_REQUESTED") {
      target=event=>{
        if (row.edit_revision_id) {
          openActivityDraft(event.currentTarget,{...row,revision_id:row.edit_revision_id},options.refreshDrafts);
          return;
        }
        workspaceDialog(event.currentTarget,"Prepare a replacement",(content,signal,closer)=>{
          activityForm(content,revisionURL(row)+"/replace",row.club_id,row,"replace",result=>{
            if (signal.aborted) return;
            void showCreatedDraft(content,signal,closer,row.club_id,result,options.refreshDrafts);
          });
        });
      };
    }
    activityHeading.append(pencil("Edit activity",target));
  }
  title.append(activityHeading);
  heading.append(title);
  const pending = row.status === "PENDING";
  if (pending) {
    const pill = element("span",row.current_publication_id ? "Update awaiting approval" : "Awaiting approval · Unpublished","status-pill");
    pill.dataset.status = "PENDING";
    applyStatusStyle(pill,"CHANGES_REQUESTED");
    heading.append(pill);
  } else if (["DRAFT","CHANGES_REQUESTED"].includes(row.status)) {
    const status=badge(row.status);
    if (row.current_publication_id && row.status==="CHANGES_REQUESTED") status.textContent="Needs changes";
    heading.append(status);
  }
  const time = element("time",dateLabel(row.activity_date),"record-meta");
  if (row.activity_date) time.dateTime = row.activity_date;
  const meta = element("p",null,"record-meta");
  if (options.showClub) meta.append(clubSymbol(row),row.club_name + " · ");
  meta.append(time);
  if (row.activity_date || options.showClub) title.append(meta);
  const actions = element("div",null,"actions");
  const recovery = row.can_recover ? (content,signal,closer)=>{
    const previous=element("section",null,"flow");
    previous.append(element("h3","Previous published version"));
    content.append(previous);
    const base=revisionURL(row).split("/revisions/")[0];
    previousVersion(previous,base,row.club_id,result=>{
      if (signal.aborted) return;
      void showCreatedDraft(content,signal,closer,row.club_id,result,options.refreshDrafts);
    },signal);
  } : undefined;
  const view = button(options.showClub ? "View more" : "View details",
    event => publicationDialog(event.currentTarget,row,Boolean(row.viewer_represents_club),recovery),"button button--quiet");
  view.append(icon("right"));
  actions.append(view);
  if (pending && options.canReview) {
    const url = revisionURL(row) + "/review";
    const form = formFor(actions,"Approve " + row.title);
    action(form,"Approve activity",()=>({url,body:{decision:"APPROVED"},replay:true,
      confirm:"Approve and publish “"+row.title+"”?"}));
    actions.append(button("More actions", event => {
      workspaceDialog(event.currentTarget,"Review " + row.title, content => {
        review(content,url,row.title,"APPROVED",{},decision=>decision!=="APPROVED");
      });
    }));
    card.dataset.reviewable = "";
  }
  card.append(heading);
  if (row.description) card.append(element("p",row.description,"activity-excerpt"));
  if (row.current_publication_id) card.append(element("p","The previously approved version remains published.","record-meta"));
  if (row.status !== "DRAFT") card.append(actions);
  parent.append(card);
}

const directoryURL="/workspace/school-clubs";

function directoryQuery(q, limit, after) {
  const params=new URLSearchParams({q,limit,recent:"true"});
  if (after) params.set("after",after);
  return directoryURL+"?"+params;
}

function schoolDirectory(school, initial, adapt) {
  const filters=disclosure(school,"Find a club",query.has("q"));
  filters.classList.add("directory-search");
  filters.querySelector("summary").prepend(icon("search"));
  const search=formFor(filters,"Find a school club");
  const term=field(search,"q","Club name","search",{optional:true,value:query.get("q") || "",max:100});
  const results=element("div",null,"record-list directory-results");
  results.id="school-club-results";
  results.setAttribute("role","region");
  results.setAttribute("aria-label","School club results");
  const status=element("p",null,"feedback");
  status.setAttribute("role","status");
  const actions=element("div",null,"actions");
  let cursor, timer, inFlight, generation=0, expanded=false, first=initial, retryRequest;
  const seen=new Set();
  const more=button("Show more clubs",()=>void load(false,cursor));
  more.setAttribute("aria-controls",results.id);
  const collapse=button("Show fewer clubs",()=>{
    expanded=false;
    render(first,true);
    more.focus({preventScroll:true});
  },"button button--quiet");
  const retry=button("Retry loading clubs",()=>retryRequest?.());
  actions.append(more,collapse,retry);

  function render(data, reset) {
    if (reset) {
      results.replaceChildren();
      seen.clear();
    }
    for (const club of data.items) {
      if (seen.has(club.id)) continue;
      seen.add(club.id);
      compactClub(results,club);
    }
    cursor=data.next_cursor;
    more.textContent=expanded ? "Load more clubs" : "Show more clubs";
    more.setAttribute("aria-expanded",String(expanded));
    const hadMoreFocus=document.activeElement===more;
    more.hidden=!cursor;
    collapse.hidden=!expanded;
    retry.hidden=true;
    status.textContent=seen.size ? "" : "No school clubs found.";
    if (!cursor && expanded && hadMoreFocus) collapse.focus({preventScroll:true});
    adapt();
  }
  async function load(reset, after) {
    const ticket=++generation;
    const controller=new AbortController();
    inFlight?.abort();
    inFlight=controller;
    more.disabled=collapse.disabled=true;
    retry.hidden=true;
    status.textContent="Loading clubs…";
    results.setAttribute("aria-busy","true");
    try {
      const data=await request(directoryQuery(term.value.trim(),reset ? 3 : 10,after),
        {signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});
      if (ticket!==generation) return;
      if (reset) {
        first=data;
        expanded=false;
      } else {
        expanded=true;
      }
      render(data,reset);
    } catch(error) {
      if (ticket===generation) {
        status.textContent=message(error);
        retryRequest=()=>void load(reset,after);
        retry.hidden=false;
      }
    } finally {
      if (ticket===generation) {
        more.disabled=collapse.disabled=false;
        results.removeAttribute("aria-busy");
        if (expanded && !cursor && document.activeElement===document.body) collapse.focus({preventScroll:true});
        adapt();
      }
    }
  }
  function searchClubs(delay) {
    generation++;
    clearTimeout(timer);
    inFlight?.abort();
    cursor=null;
    expanded=false;
    more.hidden=collapse.hidden=retry.hidden=true;
    results.replaceChildren();
    status.textContent="Loading clubs…";
    if (delay) timer=setTimeout(()=>load(true),delay);
    else void load(true);
    adapt();
  }
  term.addEventListener("input",()=>searchClubs(200));
  search.addEventListener("submit",event=>{event.preventDefault(); searchClubs(0);});
  school.append(results,actions,status);
  render(initial,true);
  return results;
}

function adaptClubLayout(grid,left,school,results,cards) {
  const desktop=matchMedia("(min-width: 48rem)");
  const gap=16;
  if (!desktop.matches) {
    grid.classList.remove("clubs-actions-below");
    results.style.removeProperty("max-height");
    results.removeAttribute("tabindex");
    return;
  }

  const viewportRoom=innerHeight-(grid.getBoundingClientRect().top+scrollY)-gap;
  const available=Math.max(left.getBoundingClientRect().height,viewportRoom,260);
  const directoryChrome=school.getBoundingClientRect().height-results.getBoundingClientRect().height;
  const cardSpace=Array.from(cards.children).reduce((height,card)=>height+card.getBoundingClientRect().height+gap,0);
  const naturalHeight=directoryChrome+results.scrollHeight;
  const threshold=grid.classList.contains("clubs-actions-below") ? -6 : 6;
  const below=cardSpace>0 && naturalHeight+cardSpace>available+threshold;
  grid.classList.toggle("clubs-actions-below",below);

  const maxList=Math.max(132,Math.floor(available-directoryChrome-(below ? 0 : cardSpace)));
  const scrollable=results.scrollHeight>maxList;
  results.style.maxHeight=scrollable ? maxList+"px" : "";
  if (scrollable) results.tabIndex=0;
  else results.removeAttribute("tabindex");
}

function clubsWorkflowDialog(trigger,title,render) {
  const scrollPosition=window.scrollY;
  const dialog=workspaceDialog(trigger,title,render);
  dialog.classList.add("clubs-workflow-dialog");
  dialog.addEventListener("close",()=>{
    if (!dialog.open) requestAnimationFrame(()=>window.scrollTo({top:scrollPosition,behavior:"instant"}));
  },{once:true});
}

function representativeModal(trigger) {
  clubsWorkflowDialog(trigger,"Become a club representative", (parent,signal)=>{
    const list=element("div",null,"club-grid");
    const status=element("p",null,"feedback");
    status.setAttribute("role","status");
    const more=button("Load more positions",()=>void load());
    parent.append(list,status,more);
    let cursor;
    async function load() {
      more.disabled=true;
      status.textContent="Loading available positions…";
      try {
        const path="/clubs/available-representative-positions"+(cursor ? "?"+new URLSearchParams({after:cursor}) : "");
        const data=await request(path);
        if (signal.aborted) return;
        for (const club of data.items) {
          const card=clubCard(list,{...club,status:"Vacant"});
          if (club.description) card.append(element("p",club.description));
          action(formFor(card,"Apply to represent "+club.name),"Apply to represent club",()=>({
            url:"/clubs/"+club.club_id+"/representative-applications",replay:true,
            confirm:"Apply to represent "+club.name+"?",
            complete:()=>{
              card.querySelector("form").replaceChildren(element("p","Application submitted."));
              status.textContent="Application submitted for "+club.name+".";
            },
          }));
        }
        cursor=data.next_cursor;
        more.hidden=!cursor;
        more.textContent="Load more positions";
        status.textContent=list.childElementCount ? "" : "There are no vacant positions available.";
      } catch(error) {
        if (!signal.aborted) {
          status.textContent=message(error);
          more.textContent="Retry loading positions";
        }
      } finally {more.disabled=false;}
    }
    void load();
  });
}

function registrationModal(trigger) {
  clubsWorkflowDialog(trigger,"Register a new club",(parent,signal,closer)=>{
    let dirty=false, confirming=false;
    const form=clubForm(parent,undefined,result=>{
      dirty=false;
      const notice=element("p","Club request submitted.","feedback");
      notice.dataset.tone="success";
      notice.setAttribute("role","status");
      parent.replaceChildren(notice,link("View club request",pageURL("club",{club:result.id})));
      closer.focus();
    });
    form.addEventListener("input",()=>{dirty=true;});
    form.addEventListener("change",()=>{dirty=true;});
    async function dismiss(event) {
      if (!dirty) return;
      event.preventDefault();
      event.stopPropagation();
      if (confirming) return;
      confirming=true;
      try {
        if (await ask("Discard the information entered for this club request?","Discard changes",closer))
          closeDialog(closer.closest("dialog"));
      } finally {confirming=false;}
    }
    closer.addEventListener("click",dismiss,{signal});
    closer.closest("dialog").addEventListener("cancel",dismiss,{signal});
  });
}

function clubAction(title,description,symbol,kind,open) {
  const control=button(null,event=>open(event.currentTarget),"club-action club-action--"+kind);
  control.setAttribute("aria-haspopup","dialog");
  control.setAttribute("aria-label",title);
  const copy=element("span",null,"club-action-copy");
  copy.append(element("strong",title),element("small",description));
  control.append(icon(symbol),copy,icon("right"));
  return control;
}

async function memberClubs(ctx) {
  const [own, schools, recent] = await Promise.all([
    request("/workspace/school-clubs?own_only=true"),
    request(directoryQuery(query.get("q") || "",3)),
    request("/workspace/club-activity"),
  ]);
  const root=document.getElementById("page-body");
  const title=document.querySelector("#main-content > h1");
  const heading=element("div",null,"page-heading workspace-clubs-heading");
  const yours=button("View your clubs",event=>{
    if (own.items.length===1 && !own.next_cursor) location.assign(pageURL("club",{club:own.items[0].id}));
    else showRepresentedClubs(event.currentTarget,own);
  },"button button--primary");
  if (own.items.length!==1 || own.next_cursor) yours.setAttribute("aria-haspopup","dialog");
  title.before(heading);
  heading.append(title,yours);

  const grid=element("div",null,"clubs-overview");
  const left=element("div",null,"flow clubs-activity-column");
  grid.append(left);
  root.append(grid);
  const ownActivity=section("Your recent activities",left);
  const count=countLabel(recent.own_count,"activity","activities");
  if (count!==null) {
    const heading=ownActivity.querySelector("h2");
    heading.classList.add("has-activity-count");
    heading.append(element("span",count,"activity-count"));
  }
  const otherActivity=section("Recent activities from other clubs",left);
  paged(ownActivity,{items:recent.own},(p,row)=>activityPreview(p,row,{showClub:true,representative:true}));
  paged(otherActivity,{items:recent.other},(p,row)=>activityPreview(p,row,{showClub:true}));
  const school=section("Your school clubs",grid);
  school.id="school-clubs-directory";
  const cards=element("div",null,"club-actions");
  grid.append(cards);
  let frame;
  function schedule() {
    cancelAnimationFrame(frame);
    frame=requestAnimationFrame(()=>adaptClubLayout(grid,left,school,results,cards));
  }
  const results=schoolDirectory(school,schools,schedule);
  const observer=new ResizeObserver(schedule);
  for (const target of [left,school,cards]) observer.observe(target);
  window.addEventListener("resize",schedule);

  if (query.get("view")==="explore") school.scrollIntoView();
  if (ctx.role!=="STUDENT") return;
  if (["requests","applications"].includes(query.get("view"))) {
    location.replace(pageURL("approvals",{tab:query.get("view")==="requests" ? "clubs" : "positions"}));
    return;
  }
  const summary=await request("/workspace/summary");
  if (summary.writable) {
    const representative=clubAction("Become a club representative","Apply for an open position.","users","sage",representativeModal);
    const register=clubAction("Register a new club","Submit a new club for approval.","school","gold",registrationModal);
    cards.append(representative,register);
    schedule();
    if (query.get("view")==="represent") representativeModal(representative);
    if (query.get("view")==="register") registrationModal(register);
  }
}

export async function clubsPage(ctx) {
  if (ctx.state) {
    const data=await request(withCursor(ctx.prefix+"/dashboard","memberships_after","memberships_after"));
    const panel=section("Clubs you represent"), grid=element("div",null,"club-grid");panel.append(grid);
    paged(grid,data.memberships,(p,c)=>clubCard(p,{...c,name:c.club_name,id:c.club_id},{manage:true}),"memberships_after");
    return;
  }
  if (ctx.role === "STUDENT" || ctx.role === "TEACHER") return memberClubs(ctx);
  const requests=await request(withCursor("/workspace/club-requests"+(query.has("club")?"?club_id="+identifier("club"):"")));
  const panel=section("School clubs");
  const search=field(panel,"filter","Find a club on this page","search",{optional:true});
  const filter=field(panel,"status","Status","select",{optional:true,choices:[["all","All clubs"],["PENDING","Awaiting review"],["ACTIVE","Active"],["CHANGES_REQUESTED","Changes requested"]],value:"all"});
  const records=[];
  paged(panel,requests,(p,row)=>{
    const item=record(p,row.name,readable(row.status));records.push([item,row]);
    item.querySelector("h3").prepend(clubSymbol({...row,club_id:row.id}));
    item.append(link("Manage representatives",pageURL("club",{club:row.id})));
    if(row.rollover || row.status==="ACTIVE") item.append(link("Representative applications",pageURL("applications",{club:row.id})));
    if(row.awaiting_review && (!row.rollover || row.can_approve))
      review(item,"/clubs/"+row.id+"/reviews",row.name,"APPROVED",{},value=>value==="APPROVED"?row.can_approve:!row.rollover);
  });
  const update=()=>{for(const [item,row] of records) item.hidden=!row.name.toLowerCase().includes(search.value.toLowerCase()) ||
    (filter.value!=="all" && row.status!==filter.value);};
  search.addEventListener("input",update);filter.addEventListener("change",update);
}

export async function clubPage(ctx) {
  const club=identifier("club");
  if(ctx.role==="SCHOOL_ADMIN") {
    const rows=await request(withCursor("/workspace/clubs/"+club+"/representatives"));
    paged(section("Club representatives"),rows,(p,m)=>{
      const row=record(p,m.full_name,readable(m.role)+" · "+readable(m.status));
      if(!m.can_end && !m.can_rejoin) return;
      const end=m.can_end;
      const label=end?"End membership":"Rejoin representative";
      const form=formFor(row,label);
      if(end) field(form,"reason","Reason (optional)","textarea",{optional:true,max:500});
      action(form,label,data=>({url:"/clubs/"+club+"/memberships/"+m.id+(end?"/end":"/rejoin"),
        body:end?data:undefined,replay:true,confirm:label+" for "+m.full_name+"?"}));
    });
    return;
  }
  if (ctx.state) {
    const data=await request(ctx.prefix+"/dashboard/clubs/"+club);
    record(section(data.name),readable(data.status),data.description);
    return;
  }
  const data = await request(withCursor("/workspace/clubs/"+club+"/details","feed_after"));
  const abilities = ctx.role === "STUDENT" && (data.status !== "ACTIVE" || data.represented)
    ? await request("/workspace/clubs/"+club+"/student-actions") : {};
  const main = document.getElementById("main-content");
  const root = document.getElementById("page-body");
  const details = element("section",null,"panel club-information");
  const heading = element("div",null,"page-heading");
  const title = main.querySelector("h1");
  title.textContent = data.name;
  const clubTitle = element("div",null,"contextual-heading");
  let identity = clubSymbol({...data,club_id:club});
  const success = successFeedback("club-success-feedback");
  const description = element("p",data.description || "This club has no description yet.","club-description");
  clubTitle.append(identity,title);
  if (data.can_add) {
    const customize = pencil("Edit club",event=>{
      editClubDialog(event.currentTarget,data,updated=>{
        Object.assign(data,updated);
        title.textContent=data.name;
        description.textContent=data.description || "This club has no description yet.";
        const symbol=clubSymbol({...data,club_id:club});
        identity.replaceWith(symbol);
        identity=symbol;
      },()=>success.show("Changes saved"));
    });
    customize.setAttribute("aria-haspopup","dialog");
    clubTitle.append(customize);
  }
  if (abilities.resubmit) clubTitle.append(pencil("Edit club details", event => {
    workspaceDialog(event.currentTarget,"Edit club details",content => clubForm(content,data));
  }));
  heading.append(clubTitle,success.region);
  details.append(heading);
  if (data.status !== "ACTIVE") details.append(badge(data.status));
  details.append(description);
  const reps = element("dl",null,"club-representatives");
  for (const [role,label] of [["STUDENT_REP","Student representative"],["TEACHER_REP","Teacher representative"]]) {
    const pair = element("div");
    pair.append(element("dt",label),element("dd",data.representatives[role] || "Not assigned"));
    reps.append(pair);
  }
  details.append(reps);
  root.append(details);
  const feed = section("Activities",root);
  feed.classList.add("club-activity-feed");
  feed.querySelector("h2").id = "club-activities-title";
  feed.setAttribute("aria-labelledby","club-activities-title");
  feed.tabIndex = 0;
  let refreshDrafts;
  if (data.can_add) {
    heading.append(link("Add activity",pageURL("new-activity",{club}),"button button--primary"));
    const feedHeading=element("div",null,"club-activities-heading");
    const title=feed.querySelector("h2");
    title.before(feedHeading);
    const drafts=button("Drafts",event=>draftList(event.currentTarget,club,refreshDrafts));
    drafts.setAttribute("aria-haspopup","dialog");
    const count=element("span",null,"activity-count");
    const setCount=value=>{
      const label=countLabel(value,"draft");
      count.hidden=label===null;
      count.textContent=label===null ? "" : value;
      drafts.setAttribute("aria-label",label===null ? "Drafts" : "Drafts · "+label);
    };
    setCount(data.draft_count);
    drafts.append(count);
    feedHeading.append(title,drafts);
    refreshDrafts=async ()=>{
      try {
        const current=await request("/workspace/clubs/"+club+"/details?limit=1");
        setCount(current.draft_count);
      } catch { setCount(null); }
    };
  }
  if (data.can_review) {
    heading.append(button("Review activities",()=>{
      const target = feed.querySelector("[data-reviewable] form button") || feed;
      target.focus();
      target.scrollIntoView({block:"nearest"});
    },"button button--primary"));
  }
  paged(feed,data.activities,(p,row)=>activityPreview(p,row,{
    canReview:data.can_review,representative:data.represented,refreshDrafts,
  }),"feed_after");
  const supports = abilities.request_teacher || abilities.invite;
  const actions = supports ? disclosure(details,"Club actions",data.status !== "ACTIVE") : null;
  if (actions) actions.classList.add("club-support-actions");
  if (data.status === "ACTIVE") root.classList.add("club-layout");
  if(abilities.request_teacher) {
    mutation(section("Teacher support",actions),"Request a teacher",{url:"/clubs/"+club+"/teacher-assistance",replay:true,
      confirm:"Ask the School Admin to invite a teacher for this club?"});
  }
  if(abilities.invite) {
    const form=formFor(section("Teacher invitation",actions),"Choose teacher");
    const teacher=teacherPicker(form);
    action(form,"Invite teacher",values=>({url:"/clubs/"+club+"/"+abilities.invite,
      body:{teacher_account_id:values.teacher_account_id},replay:true,
      confirm:"Invite "+teacher.selectedOptions[0].text+" to represent "+data.name+"?"}));
  }
}
export async function applicationsPage(ctx) {
  if(ctx.role==="SCHOOL_ADMIN") {
    if(!query.has("club")) {
      const clubs=await request(withCursor("/workspace/club-requests?rollover_only=true"));
      paged(section("Clubs and representative applications"),clubs,(p,c)=>record(p,c.name,readable(c.status)).append(
        link("Review applications",pageURL("applications",{club:c.id}))));
      return;
    }
    const club=identifier("club"), url="/clubs/"+club+"/representative-applications";
    paged(section("Club applications"),await request(withCursor(url)),(p,a)=>{
      const row=record(p,a.applicant_name,readable(a.status));
      row.querySelector("h3").classList.add("club-identity-heading");
      row.querySelector("h3").prepend(clubSymbol(a));
      if(a.can_review) review(row,url+"/"+a.id+"/review",a.applicant_name,"SELECTED",{},value=>value!=="SELECTED" || a.can_select);
    });
  } else {
    document.querySelector("#main-content > h1").textContent="Become a club representative";
    if(!query.has("application")) paged(section("Available positions"),await request(withCursor("/clubs/available-representative-positions")),(p,item)=>{
      const row=record(p,item.name,item.description);
      mutation(row,"Apply to represent club",{url:"/clubs/"+item.club_id+"/representative-applications",confirm:"Apply to represent "+item.name+"?",replay:true});
    });
    paged(section("My applications"),await request(withCursor("/clubs/my-representative-applications"+(query.has("application")?"?application_id="+identifier("application"):""),"applications_after")),(p,a)=>{
      const item=record(p,a.club_name,readable(a.status)+(a.review_comments ? " · "+a.review_comments : ""));
      const title=item.querySelector("h3");
      title.classList.add("club-identity-heading");
      title.prepend(clubSymbol(a));
      item.append(link("View club",pageURL("club",{club:a.club_id})));
    },"applications_after");
  }
}
export async function invitationsPage() {
  paged(section("Pending invitations"),await request("/clubs/teacher-invitations"),(p,item)=>{
    const row=record(p,item.club_name);
    const form=formFor(row,"Invitation response");
    field(form,"decision","Response","select",{choices:[["ACCEPT","Accept"],["DECLINE","Decline"]]});
    action(form,"Respond to invitation",data=>({url:"/clubs/"+item.club_id+"/teacher-invitation",body:{decision:data.decision,membership_id:item.membership_id},confirm:readable(data.decision)+" the invitation to "+item.club_name+"?"}));
  });
}


export async function teacherAssistancePage() {
  const data=await request(withCursor("/workspace/teacher-assistance"));
  const panel=section("Requests for teacher support");
  paged(panel,data,(parent,row)=>{
    const item=record(parent,row.name,readable(row.status));
    if(row.status!=="PENDING") return;
    const form=formFor(item,"Assign teacher to "+row.name);
    const teacher=teacherPicker(form);
    action(form,"Send invitation",values=>({
      url:"/clubs/"+row.club_id+"/teacher-assistance/"+row.id,
      body:{teacher_account_id:values.teacher_account_id},replay:true,
      confirm:"Invite "+teacher.selectedOptions[0].text+"? The teacher must accept before joining."}));
    const decline=formFor(item,"Decline assistance");
    action(decline,"Decline request",()=>({url:"/clubs/"+row.club_id+"/teacher-assistance/"+row.id,
      body:{decline:true},replay:true,confirm:"Decline this request for teacher assistance?"}));
    decline.querySelector("button").className="button button--quiet";
  });
}
