import { closeDialog, openDialog } from "../core/layout.js";
import { byId, element, message, request } from "../core/workspace-ui.js";
import { clubSymbol } from "./workspace-cards.js";

const defaults = {icon_key:"users-round",colour_key:"forest"};
let catalog;

export function chooseClubAppearance(trigger, club, save) {
  const dialog = byId("club-appearance");
  const body = byId("club-appearance-content");
  const submit = dialog.querySelector("[data-confirm]");
  const cancel = dialog.querySelector("[data-close-dialog]");
  const status = dialog.querySelector("[data-dialog-status]");
  const controller = new AbortController();
  const {signal} = controller;
  let busy = false;
  let pending;
  const selection = {icon_key:club.icon_key || defaults.icon_key,colour_key:club.colour_key || defaults.colour_key};
  body.replaceChildren();
  status.textContent = "Loading appearance options…";
  submit.disabled = true;
  dialog.addEventListener("close",()=>controller.abort(),{once:true});
  dialog.addEventListener("cancel",event=>{ if (busy) event.preventDefault(); },{signal});
  openDialog(dialog,trigger);

  async function render() {
    try {
      catalog ??= await request("/static/icons/club-appearance.json");
      if (signal.aborted) return;
      status.textContent = "";
      const preview = element("div",null,"appearance-preview");
      const updatePreview = () => preview.replaceChildren(clubSymbol(selection),element("strong",club.name || "Your club"));
      updatePreview();
      body.append(preview);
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
            pending=undefined;
            updatePreview();
          });
          group.append(control);
        }
        body.append(group);
      }
      options("colour_key","Colour",Object.entries(catalog.colours).map(([key,[name]])=>[key,name]),true);
      options("icon_key","Icon",catalog.icons.map(key=>[key,key.replaceAll("-"," ")]));
      submit.disabled = false;
      submit.addEventListener("click",async ()=>{
        if (busy) return;
        busy = true;
        submit.disabled = cancel.disabled = true;
        status.textContent="Saving appearance…";
        pending ??= crypto.randomUUID();
        try {
          await save({...selection},pending);
          closeDialog(dialog);
        } catch(error) {
          status.textContent=message(error);
        } finally {
          busy = false;
          submit.disabled = cancel.disabled = false;
        }
      },{signal});
    } catch(error) {
      if (!signal.aborted) status.textContent=message(error);
    }
  }
  void render();
}
