import { activityEditor } from "./activity-editor.js";
import {badge, clubCard, disclosure, icon, dateLabel} from "../components/workspace-cards.js";
import { authFetch } from "../session.js";
import { action, button, element, field, formFor, link, message, paged, pageURL, query, readable, record, request, section } from "../core/workspace-ui.js";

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
export function publication(parent, row) {
  record(parent,row.title,[row.club_name,row.activity_date,row.category,row.description].filter(Boolean).join(" · "));
}
export function revisionRow(parent,row) {
  const card=element("article",null,"compact-row");
  const content=element("div",null,"row-content");
  content.append(element("h3",row.title || "Untitled draft"),
    element("p",[row.club_name,dateLabel(row.submitted_at || row.activity_date)].filter(Boolean).join(" · ")));
  card.append(content,badge(row.status),link("View revision",revisionLink(row.club_id,row),"button button--secondary"));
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
function activityForm(parent, url, club, data = {}, mode = "create") {
  if(mode==="create" || mode==="edit") return activityEditor(parent,club,data);
  const label = {create:"Create draft",edit:"Save draft",correct:"Create corrected draft",replace:"Create replacement draft"}[mode];
  const form = formFor(parent,label);
  for (const [name,title,type,min,max] of [
    ["title","Title","text",2,200],["description","Description","textarea",1,10000],
    ["activity_date","Activity date","date"],["category","Category (optional)","text",2,100],
  ]) field(form,name,title,type,{value:data[name],min,max,optional:name==="category"});
  action(form,label, values => ({url,body:{...values,category:values.category.trim() || null},method:mode==="edit"?"PUT":"POST",
    replay:mode!=="edit",next:result=>revisionLink(club,result)}));
}
function mutation(parent,label,operation) {
  action(formFor(parent,label),label,() => operation);
}
export async function revisionPage(ctx) {
  const club=identifier("club"), activity=identifier("activity"), revision=identifier("revision");
  const base = ctx.prefix + "/clubs/" + club + "/activities/" + activity;
  const url = base + "/revisions/" + revision;
  const data = await request(withCursor(withCursor(url,"attachments_after","attachments_after"),"reviews_after","reviews_after"));
  const detail = section(data.title || "Revision");
  record(detail,`Revision ${data.revision_number} · ${readable(data.status)}`,[data.description,data.activity_date,data.category].filter(Boolean).join("\n"));
  paged(section("Attachments"),data.attachments,(parent,file) => {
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
    activityForm(section("Edit activity"),url,club,data,"edit");
    const form = formFor(section("Optional attachment"),"Upload attachment");
    field(form,"file","File (PDF, PNG or JPEG)","file").accept=".pdf,.png,.jpg,.jpeg";
    action(form,"Upload attachment",() => ({url:url+"/attachments",body:new FormData(form),replay:true}));

  } else if (data.status==="CHANGES_REQUESTED" || data.is_published) {
    const mode = data.is_published ? "replace" : "correct";
    activityForm(section(data.is_published ? "Prepare a replacement" : "Correct this activity"),url+"/"+mode,club,data,mode);
  }
  if (data.is_published) {
    const previous = section("Previous published version");
    const trigger = button("Preview previous version",async () => {
      trigger.disabled=true;
      try {
        const prior=await request(base+"/previous-version");
        record(previous,prior.title,[prior.activity_date,prior.description,prior.category,
          "Recovery deadline " + new Date(prior.recovery_expires_at).toLocaleString(),
          ...prior.attachments.map(file=>file.file_name),`${prior.unavailable_attachment_count} unavailable attachments`].filter(Boolean).join("\n"));
        mutation(previous,"Restore as draft",{url:base+"/restore-previous-version",body:{expected_revision_id:prior.revision_id},
          replay:true,confirm:`Restore revision ${prior.revision_number} of “${prior.title}” as a new draft? The current publication stays available.`,
          next:result=>revisionLink(club,result)});
        trigger.remove();
      } catch(error) { previous.querySelector("[role=status]").textContent = error.status===404 ? "No previous version is available." : message(error); trigger.disabled=false; }
    });
    const status=element("p"); status.setAttribute("role","status"); previous.append(trigger,status);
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
      for(const t of data.items) teacher.add(new Option(t.full_name+" · "+t.id.slice(0,8),t.id));
      cursor=data.next_cursor; more.hidden=!cursor; status.textContent=data.items.length ? "Choose a teacher from the results." : "No teachers found.";
    } catch(error) { if(ticket===version) status.textContent=message(error)+" Search again to retry."; }
    finally { if(ticket===version) more.disabled=false; }
  }
  search.addEventListener("input",()=>{
    const ticket=++version; clearTimeout(timer); teacher.length=1; more.hidden=true; status.textContent="";
    timer=setTimeout(()=>load(ticket),250);
  });
  void load(version);
  return teacher;
}
function clubForm(parent, existing) {
  const form=formFor(parent,"Club request");
  field(form,"name","Club name","text",{min:2,max:150,value:existing?.name});
  field(form,"description","Description (optional)","textarea",{optional:true,max:5000,value:existing?.description});
  field(form,"category","Club category","text",{min:2,max:100,value:existing?.category});
  const mode=field(form,"teacher_mode","Teacher support","select",{choices:[["choose","Choose a teacher"],["request","Request a teacher"]],value:"choose"});
  const picker=element("div",null,"flow"); form.append(picker);
  const teacher=teacherPicker(picker);
  mode.addEventListener("change",()=>{picker.hidden=mode.value==="request"; teacher.required=!picker.hidden;});
  action(form,existing?"Resubmit club":"Request club", data=>({
    url:existing?"/clubs/"+existing.club_id+"/resubmit":"/clubs",
    body:{name:data.name,description:data.description,category:data.category,teacher_account_id:mode.value==="choose"?data.teacher_account_id:null,request_teacher:mode.value==="request"},
    confirm:mode.value==="request"?`Request “${data.name}” and ask the administrator to find a teacher?`:`Submit “${data.name}” with ${teacher.selectedOptions[0].text} as the invited teacher?`,replay:true,
    next:r=>pageURL("club",{club:r.id}),
  }));
}
export async function clubsPage(ctx) {
  if(ctx.state || ctx.role==="TEACHER") {
    const data=await request(withCursor(ctx.prefix+"/dashboard","memberships_after","memberships_after"));
    const panel=section("Clubs you represent"), grid=element("div",null,"club-grid");panel.append(grid);
    paged(grid,data.memberships,(p,c)=>clubCard(p,{...c,name:c.club_name,id:c.club_id},{manage:true}),"memberships_after");
    return;
  }
  if(ctx.role==="STUDENT") {
    const own=await request(withCursor("/workspace/school-clubs?own_only=true","memberships_after"));
    const panel=section("Clubs you represent"), grid=element("div",null,"club-grid");panel.append(grid);
    paged(grid,own,(p,c)=>clubCard(p,c,{manage:true}),"memberships_after");
    const root=document.getElementById("page-body");
    const explore=disclosure(root,"Explore school clubs",query.get("view")==="explore");
    const search=formFor(explore,"Find a club");
    const term=field(search,"q","Club name","search",{optional:true,value:query.get("q") || ""});
    search.append(button("Search",()=>location.assign(pageURL("clubs",{view:"explore",q:term.value}))));
    const schools=await request(withCursor("/workspace/school-clubs?q="+encodeURIComponent(query.get("q") || ""),"school_after"));
    const schoolGrid=element("div",null,"club-grid");explore.append(schoolGrid);
    paged(schoolGrid,schools,(p,c)=>clubCard(p,c),"school_after");
    const opportunities=disclosure(root,"Become a club representative",query.get("view")==="represent");
    opportunities.append(element("p","Apply for a vacant position in an existing club. The School Admin selects a representative."));
    const positions=await request(withCursor("/clubs/available-representative-positions","positions_after"));
    paged(opportunities,positions,(p,c)=>{
      const card=clubCard(p,{...c,status:"Vacant"});
      mutation(card,"Apply to represent club",{url:"/clubs/"+c.club_id+"/representative-applications",replay:true,
        confirm:"Apply to represent "+c.name+"?"});
    },"positions_after");
    const applications=disclosure(root,"Your representative requests",query.get("view")==="applications");
    const applied=await request(withCursor("/clubs/my-representative-applications","applications_after"));
    paged(applications,applied,(p,a)=>record(p,"Representative request",readable(a.status)+(a.review_comments?" · "+a.review_comments:""))
      .append(link("View club",pageURL("club",{club:a.club_id}))),"applications_after");
    const requests=disclosure(root,"Your club requests",query.get("view")==="requests");
    paged(requests,await request(withCursor("/workspace/club-requests")),(p,c)=>{
      const card=clubCard(p,c);card.append(link("View club",pageURL("club",{club:c.id})));
    });
    const summary=await request("/workspace/summary");
    if(summary.writable) clubForm(disclosure(root,"Register a new club",query.get("view")==="register"));
    return;
  }
  const requests=await request(withCursor("/workspace/club-requests"+(query.has("club")?"?club_id="+identifier("club"):"")));
  const panel=section("School clubs");
  const search=field(panel,"filter","Find a club on this page","search",{optional:true});
  const filter=field(panel,"status","Status","select",{optional:true,choices:[["all","All clubs"],["PENDING","Awaiting review"],["ACTIVE","Active"],["CHANGES_REQUESTED","Changes requested"]],value:"all"});
  const records=[];
  paged(panel,requests,(p,row)=>{
    const item=record(p,row.name,readable(row.status));records.push([item,row]);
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
  const data=await request(ctx.prefix+"/dashboard/clubs/"+club);
  record(section(data.name),readable(data.status),data.description);
  if(ctx.role!=="STUDENT" || ctx.state) return;
  const abilities=await request("/workspace/clubs/"+club+"/student-actions");
  if(abilities.resubmit) clubForm(section("Revise club request"),data);
  if(abilities.create_activity) activityForm(section("New activity"),"/clubs/"+club+"/activities",club);
  if(abilities.request_teacher) {
    mutation(section("Teacher support"),"Request a teacher",{url:"/clubs/"+club+"/teacher-assistance",replay:true,
      confirm:"Ask the School Admin to invite a teacher for this club?"});
  }
  if(abilities.invite) {
    const form=formFor(section("Teacher invitation"),"Choose teacher");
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
      if(a.can_review) review(row,url+"/"+a.id+"/review",a.applicant_name,"SELECTED",{},value=>value!=="SELECTED" || a.can_select);
    });
  } else {
    document.querySelector("#main-content > h1").textContent="Become a club representative";
    if(!query.has("application")) paged(section("Available positions"),await request(withCursor("/clubs/available-representative-positions")),(p,item)=>{
      const row=record(p,item.name,item.description);
      mutation(row,"Apply to represent club",{url:"/clubs/"+item.club_id+"/representative-applications",confirm:"Apply to represent "+item.name+"?",replay:true});
    });
    paged(section("My applications"),await request(withCursor("/clubs/my-representative-applications"+(query.has("application")?"?application_id="+identifier("application"):""),"applications_after")),(p,a)=>record(p,"Representative application",readable(a.status)+" · "+(a.review_comments || a.club_id)).append(link("View club",pageURL("club",{club:a.club_id}))),"applications_after");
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
