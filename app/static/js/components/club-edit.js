import { closeDialog, openDialog } from "../core/layout.js";
import { ask, byId, element, field, formFor, message, request } from "../core/workspace-ui.js";
import { appearanceOptions, appearanceSelection } from "./club-appearance.js";
import { clubImageURL, identityImageEditor } from "./identity-image.js";
import { clubSymbol } from "./workspace-cards.js";

export function editClubDialog(trigger, club, onUpdate, onSaved) {
  const dialog=byId("edit-club");
  const content=byId("edit-club-content");
  const save=dialog.querySelector("[data-confirm]");
  const cancel=dialog.querySelector("[data-close-dialog]");
  const status=dialog.querySelector("[data-dialog-status]");
  const controller=new AbortController();
  const {signal}=controller;
  content.replaceChildren();
  const tabs=element("div",null,"approval-tabs image-tabs");
  tabs.setAttribute("role","tablist");
  tabs.setAttribute("aria-label","Edit club");
  const panes=["Club details","Club icon & logo"].map((label,index)=>{
    const tab=element("button",label,"approval-tab");
    const panel=element("div",null,"flow");
    tab.type="button";
    tab.id="edit-club-tab-"+index;
    panel.id="edit-club-pane-"+index;
    tab.setAttribute("role","tab");
    tab.setAttribute("aria-controls",panel.id);
    panel.setAttribute("role","tabpanel");
    panel.setAttribute("aria-labelledby",tab.id);
    tabs.append(tab);
    tab.addEventListener("click",()=>select(index));
    return {tab,panel};
  });
  function select(index, focus = false) {
    panes.forEach(({tab,panel},position)=>{
      const selected=position===index;
      tab.setAttribute("aria-selected",String(selected));
      tab.tabIndex=selected ? 0 : -1;
      panel.hidden=!selected;
    });
    if (focus) panes[index].tab.focus();
  }
  tabs.addEventListener("keydown",event=>{
    const current=panes.findIndex(({tab})=>tab===event.target);
    if (current<0) return;
    const index={ArrowLeft:1-current,ArrowRight:1-current,Home:0,End:1}[event.key];
    if (index===undefined) return;
    event.preventDefault();
    select(index,true);
  });
  const [details,appearance]=panes.map(({panel})=>panel);
  content.append(tabs,details,appearance);
  select(0);

  const form=formFor(details,"Club details");
  const name=field(form,"name","Club name","text",{min:2,max:150,value:club.name});
  const description=field(form,"description","Description (optional)","textarea",{optional:true,max:5000,value:club.description});
  const selection=appearanceSelection(club);
  const icons=element("div",null,"flow");
  appearance.append(icons);
  const logo=identityImageEditor(appearance,clubImageURL(club.id),"Club logo",clubSymbol(selection),{deferred:true});
  let baseline={name:club.name,description:club.description,...selection};
  const values=()=>({
    name:name.value.trim(),
    description:description.value===(baseline.description ?? "") ? baseline.description : description.value.trim() || null,
    ...selection,
  });
  const fieldsDirty=()=>{
    const changes=values();
    return Object.keys(changes).some(key=>changes[key]!==baseline[key]);
  };
  const dirty=()=>fieldsDirty() || logo.dirty();
  let busy=false, confirming=false, pending, savedFields=false, updatePreview;
  signal.addEventListener("abort",logo.dispose,{once:true});
  dialog.addEventListener("close",()=>controller.abort(),{once:true});
  cancel.disabled=false;
  save.disabled=true;
  status.textContent="Loading appearance options…";
  openDialog(dialog,trigger);
  select(0,true);
  appearanceOptions(icons,selection,()=>name.value.trim(),signal).then(update=>{
    if (signal.aborted) return;
    updatePreview=update;
    status.textContent="";
    save.disabled=false;
  }).catch(error=>{if (!signal.aborted) status.textContent=message(error);});
  name.addEventListener("input",()=>updatePreview?.());
  icons.addEventListener("change",()=>logo.updateFallback(clubSymbol(selection)));

  async function dismiss(event) {
    if (!busy && !dirty() && !pending) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy || confirming) return;
    confirming=true;
    const copy=pending ? "A save may have reached ClubOS. Close and reload the club?" :
      savedFields ? "Discard unsaved changes? Changes already saved will remain." : "Discard unsaved club changes?";
    try {
      if (await ask(copy,"Discard changes",cancel)) {
        closeDialog(dialog);
        if (pending) location.reload();
      }
    } finally {confirming=false;}
  }
  cancel.addEventListener("click",dismiss,{signal});
  dialog.addEventListener("cancel",dismiss,{signal});

  async function submit() {
    if (busy || save.disabled) return;
    if (!pending) {
      name.setCustomValidity(name.value.trim().length<2 ? "Enter a club name with at least two characters." : "");
      if (!form.checkValidity()) {select(0); form.reportValidity(); return;}
      const error=logo.validation();
      if (error) {select(1); status.textContent=error; return;}
    }
    const changingLogo=logo.dirty();
    busy=true;
    content.inert=cancel.disabled=save.disabled=true;
    status.textContent="Saving changes…";
    let savingLogo=false;
    try {
      if (pending || fieldsDirty()) {
        pending ??= {body:{expected:baseline,changes:values()},key:crypto.randomUUID()};
        const updated=await request("/clubs/"+club.id+"/details",{
          method:"PUT",headers:{"Content-Type":"application/json","Idempotency-Key":pending.key},
          body:JSON.stringify(pending.body),
        });
        pending=undefined;
        baseline=updated;
        name.value=updated.name;
        description.value=updated.description || "";
        Object.assign(selection,appearanceSelection(updated));
        savedFields=true;
        onUpdate(updated);
      }
      savingLogo=true;
      await logo.save();
      closeDialog(dialog);
      if (savedFields || changingLogo) onSaved();
    } catch (error) {
      if (!savingLogo && error.status && error.status<500) pending=undefined;
      const reason=typeof error.detail==="string" ? error.detail : savingLogo && error.message ? error.message : message(error);
      status.textContent=savingLogo && savedFields ? "Club details and icon saved. The logo change needs a retry. "+reason :
        pending ? reason+" Retry to confirm the original save." : reason;
      if (savingLogo) select(1);
    } finally {
      busy=false;
      content.inert=Boolean(pending);
      cancel.disabled=save.disabled=false;
      if (dialog.open) save.focus();
    }
  }
  name.addEventListener("input",()=>name.setCustomValidity(""));
  save.addEventListener("click",()=>void submit(),{signal});
  form.addEventListener("submit",event=>{event.preventDefault(); void submit();});
}
