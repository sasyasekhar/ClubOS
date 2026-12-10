import { closeDialog, openDialog } from "../core/layout.js";
import { byId, element, message, request } from "../core/workspace-ui.js";
import { clubSymbol } from "./workspace-cards.js";

const defaults = {icon_key:"users-round",colour_key:"forest"};
let catalog;

export function appearanceSelection(club) {
  return {icon_key:club.icon_key || defaults.icon_key,colour_key:club.colour_key || defaults.colour_key};
}

export async function appearanceOptions(parent, selection, name, signal) {
  catalog ??= await request("/static/icons/club-appearance.json");
  if (signal.aborted) return;
  const preview = element("div",null,"appearance-preview");
  const updatePreview = () => preview.replaceChildren(clubSymbol(selection),element("strong",name() || "Your club"));
  updatePreview();
  parent.append(preview);
  function options(key, label, entries, colour = false) {
    const group = element("fieldset",null,colour ? "appearance-options appearance-colours" : "appearance-options");
    group.append(element("legend",label));
    for (const [value,title] of entries) {
      const control = element("label",null,"appearance-option");
      control.title = title;
      const input = element("input");
      input.type = "radio";
      input.name = key;
      input.value = value;
      input.checked = selection[key] === value;
      control.append(input,clubSymbol({...defaults,[key]:value}),element("span",title,"sr-only"));
      input.addEventListener("change",()=>{
        selection[key]=value;
        updatePreview();
      });
      group.append(control);
    }
    parent.append(group);
  }
  options("colour_key","Colour",Object.entries(catalog.colours).map(([key,[label]])=>[key,label]),true);
  options("icon_key","Icon",catalog.icons.map(key=>[key,key.replaceAll("-"," ")]));
  return updatePreview;
}

export function chooseClubAppearance(trigger, club, save) {
  const dialog = byId("club-appearance");
  const body = byId("club-appearance-content");
  const submit = dialog.querySelector("[data-confirm]");
  const status = dialog.querySelector("[data-dialog-status]");
  const controller = new AbortController();
  const {signal} = controller;
  const selection = appearanceSelection(club);
  body.replaceChildren();
  status.textContent = "Loading appearance options…";
  submit.disabled = true;
  dialog.addEventListener("close",()=>controller.abort(),{once:true});
  openDialog(dialog,trigger);
  appearanceOptions(body,selection,()=>club.name,signal).then(()=>{
    if (signal.aborted) return;
    status.textContent="";
    submit.disabled=false;
    submit.addEventListener("click",()=>{
      save({...selection});
      closeDialog(dialog);
    },{signal});
  }).catch(error=>{if (!signal.aborted) status.textContent=message(error);});
}
