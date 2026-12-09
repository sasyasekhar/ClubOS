import { closeDialog, openDialog } from "../core/layout.js";
import { byId, element, message, request } from "../core/workspace-ui.js";
import { clubImageURL, identityImageEditor } from "./identity-image.js";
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
  const iconPane=element("div",null,"flow");
  iconPane.id="appearance-icon-panel";
  body.append(iconPane);
  if (club.club_id) {
    const logoPane=element("div",null,"flow");
    logoPane.id="appearance-logo-panel";
    const tabs=element("div",null,"approval-tabs image-tabs");
    tabs.setAttribute("role","tablist");
    tabs.setAttribute("aria-label","Club appearance");
    const panes=[iconPane,logoPane];
    const controls=["Icon & colour","Club logo"].map((label,index)=>{
      const tab=element("button",label,"approval-tab");
      tab.type="button";
      tab.id=panes[index].id+"-tab";
      tab.setAttribute("role","tab");
      tab.setAttribute("aria-controls",panes[index].id);
      panes[index].setAttribute("role","tabpanel");
      panes[index].setAttribute("aria-labelledby",tab.id);
      tab.addEventListener("click",()=>select(index));
      tabs.append(tab);
      return tab;
    });
    function select(index) {
      controls.forEach((tab,position)=>{
        tab.setAttribute("aria-selected",String(position===index));
        tab.tabIndex=position===index ? 0 : -1;
        panes[position].hidden=position!==index;
      });
      submit.hidden=index===1;
    }
    tabs.addEventListener("keydown",event=>{
      const index={ArrowLeft:1-controls.indexOf(event.target),ArrowRight:1-controls.indexOf(event.target),
        Home:0,End:1}[event.key];
      if (index===undefined) return;
      event.preventDefault();
      select(index);
      controls[index].focus();
    });
    body.prepend(tabs);
    body.append(logoPane);
    const dispose=identityImageEditor(logoPane,clubImageURL(club.club_id),"Club logo",clubSymbol(selection));
    signal.addEventListener("abort",dispose,{once:true});
    select(0);
  } else {
    submit.hidden=false;
  }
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
      iconPane.append(preview);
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
        iconPane.append(group);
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
