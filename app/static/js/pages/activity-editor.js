import {ask, button, element, field, formFor, link, message, pageURL, query, request, section} from "../core/workspace-ui.js";
import { closeDialog } from "../core/layout.js";

let activeEditor;

export async function saveBeforeLeaving(trigger) {
  if (!activeEditor?.dirty()) return true;
  try { await activeEditor.save(); return true; }
  catch {
    return ask("Your latest draft changes could not be saved. Leaving will discard these changes. Stay on this page to retry.",
      "Leave without saving", trigger);
  }
}

export function guardDraftDialog(closer, signal, editor) {
  const dialog=closer.closest("dialog");
  let closing=false;
  async function finish(event) {
    event.preventDefault();
    event.stopPropagation();
    if (closing) return;
    closing=true;
    try {
      if (await saveBeforeLeaving(closer)) closeDialog(dialog);
    } finally {closing=false;}
  }
  closer.addEventListener("click",finish,{signal});
  dialog.addEventListener("cancel",finish,{signal});
  signal.addEventListener("abort",editor.dispose,{once:true});
}

export function activityEditor(parent, club, data = {}, {correction, onSubmitted = () => location.reload()} = {}) {
  const hasDraft = data.revision_id && (!correction || data.status === "DRAFT");
  const form = formFor(parent, correction ? "Correct activity" : hasDraft ? "Edit draft" : "New activity");
  form.classList.add("editor"); form.noValidate = true;
  const controls = {};
  for (const [name,label,type,max] of [
    ["title","Title","text",200], ["description","Description","textarea",10000],
    ["activity_date","Activity date","date"], ["category","Category (optional)","text",100],
  ]) controls[name] = field(form,name,label,type,{value:data[name],optional:true,max});
  const status=element("p",hasDraft ? "Saved" : "Draft · saves as you type","save-status");
  status.setAttribute("role","status"); form.append(status);
  const actions=element("div",null,"actions"); form.append(actions);
  let locationData=hasDraft ? {...data} : {}, version=data.edit_version || 0;
  let saved=JSON.stringify(values()), timer, pending, inFlight, submitting=false;
  function values() {
    return Object.fromEntries(Object.entries(controls).map(([name,control])=>[name,control.value.trim() || null]));
  }
  const dirty=()=>JSON.stringify(values())!==saved;
  async function persist() {
    clearTimeout(timer);
    if (inFlight) { await inFlight; return persist(); }
    if (!dirty() && locationData.revision_id) return locationData;
    status.textContent="Saving…";
    const base="/clubs/"+club;
    const existing=Boolean(locationData.revision_id);
    const startingCorrection=correction && !existing;
    if (!pending) {
      const body=startingCorrection ? correction.fields : values();
      pending={key:startingCorrection ? correction.id : crypto.randomUUID(),body,snapshot:JSON.stringify(body)};
    }
    const operation=pending;
    const url=existing ? base+"/activities/"+locationData.activity_id+"/revisions/"+locationData.revision_id+"/autosave"
      : startingCorrection ? correction.url : base+"/activity-drafts";
    inFlight=request(url,{method:existing?"PUT":"POST",headers:{"Content-Type":"application/json","Idempotency-Key":operation.key},
      body:JSON.stringify(existing?{...operation.body,expected_version:version}:operation.body)});
    try {
      const result=await inFlight;
      locationData={...locationData,...result}; version=result.edit_version;
      saved=operation.snapshot; pending=undefined; status.textContent="Saved";
      if(!existing && !correction) history.replaceState(null,"",pageURL("revision",{club,activity:result.activity_id,revision:result.revision_id}));
    } catch(error) {
      if (error.status && error.status < 500 && error.status !== 409) pending=undefined;
      status.textContent="Save failed. "+(error.status===409 ? "This draft changed elsewhere. Reload to review the saved version." : message(error));
      throw error;
    } finally { inFlight=undefined; }
    if(dirty()) return persist();
    return locationData;
  }
  const editor={dirty,save:persist,dispose:()=>{
    clearTimeout(timer);
    if(activeEditor===editor) activeEditor=undefined;
  }};
  activeEditor=editor;
  form.addEventListener("input",()=>{
    clearTimeout(timer); status.textContent="Unsaved changes";
    timer=setTimeout(()=>persist().catch(()=>{}),900);
  });
  form.addEventListener("submit",event=>{event.preventDefault(); persist().catch(()=>{});});
  actions.append(button("Save draft",()=>persist().catch(()=>{})));
  const submitLabel=correction ? "Resubmit activity" : "Submit activity";
  actions.append(button(submitLabel,async event=>{
    if(submitting) return;
    const trigger=event.currentTarget;
    for(const name of ["title","description","activity_date"]) controls[name].required=true;
    controls.title.minLength=2;
    if(!form.reportValidity()) return;
    submitting=true;
    try {
      await persist();
      if(!await ask("Send “"+controls.title.value+"” to your club’s teacher for review?",submitLabel,trigger)) return;
      trigger.disabled=true;
      await request("/clubs/"+club+"/activities/"+locationData.activity_id+"/revisions/"+locationData.revision_id+"/submit",{method:"POST"});
      onSubmitted();
    } catch(error) { status.textContent="Submission failed. "+message(error); }
    finally { submitting=false; trigger.disabled=false; }
  },"button button--primary"));
  if(!hasDraft && !correction) {
    const attachment=button("Add attachments",async()=>{
      try {
        await persist();
        location.assign(pageURL("revision",{club,activity:locationData.activity_id,revision:locationData.revision_id}));
      } catch { /* The save status explains the failure. */ }
    },"button button--quiet");
    actions.append(attachment);
  }
  return editor;
}

export async function newActivity() {
  const club=query.get("club");
  if (club) {
    if (!/^[0-9a-f-]{36}$/i.test(club)) throw Object.assign(new Error(), {status:404});
    const abilities=await request("/workspace/clubs/"+club+"/student-actions");
    if (!abilities.create_activity) throw Object.assign(new Error(), {status:403});
    return activityEditor(section("Add activity"),club);
  }
  const data=await request("/workspace/school-clubs?own_only=true");
  const summary=await request("/workspace/summary");
  const panel=section("New activity");
  if(!summary.writable || !data.items.length) {
    panel.append(element("p","An active representative position and an open academic year are required."));
    return;
  }
  const picker=formFor(panel,"Choose club");
  const select=field(picker,"club","Club","select",{choices:data.items.map(c=>[c.id,c.name])});
  if(data.next_cursor) {
    const more=button("Load more clubs",async()=>{
      more.disabled=true;
      try {
        const next=await request("/workspace/school-clubs?own_only=true&after="+encodeURIComponent(data.next_cursor));
        for(const club of next.items) select.add(new Option(club.name,club.id));
        data.next_cursor=next.next_cursor;
        if(!data.next_cursor) more.remove();
      } catch(error) { more.textContent="Retry loading clubs"; more.title=message(error); }
      finally { more.disabled=false; }
    });
    picker.append(more);
  }
  let current="";
  const editor=element("div"); panel.append(editor);
  const show=()=>{
    current=select.value;
    activeEditor=undefined;
    editor.replaceChildren();
    if(select.value) activityEditor(editor,select.value);
  };
  select.addEventListener("change",async()=>{
    if(await saveBeforeLeaving(select)) show();
    else select.value=current;
  });
  if(data.items.length===1) {select.value=data.items[0].id; show();}
}
