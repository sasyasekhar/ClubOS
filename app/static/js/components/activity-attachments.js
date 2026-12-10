import { closeDialog, openDialog } from "../core/layout.js";
import { button, element, link, message } from "../core/workspace-ui.js";
import { authFetch } from "../session.js";
import { icon } from "./workspace-cards.js";

const imageTypes=new Set(["image/png","image/jpeg"]);

async function fetchPreview(url, signal, options = {}) {
  const response=await authFetch(url+"/preview?"+new URLSearchParams(options),{signal});
  if (!response.ok) throw Object.assign(new Error(),{status:response.status});
  const blob=await response.blob();
  if (!imageTypes.has(blob.type)) throw Object.assign(new Error(),{status:415});
  return {blob,pages:Number(response.headers.get("X-Document-Pages"))};
}

function openPreview(trigger, file, url) {
  const parentDialog=trigger.closest("dialog");
  const scrollPosition=parentDialog?.scrollTop;
  const dialog=element("dialog",null,"dialog attachment-viewer");
  const heading=element("h2",file.file_name);
  heading.id="attachment-preview-title";
  dialog.setAttribute("aria-labelledby",heading.id);
  const status=element("p","Loading preview…","feedback");
  status.setAttribute("role","status");
  const body=element("div",null,"flow");
  const actions=element("div",null,"actions dialog-actions");
  function dismiss() {
    closeDialog(dialog);
    if (parentDialog) parentDialog.scrollTop=scrollPosition;
  }
  const close=button("Close",dismiss);
  close.autofocus=true;
  const pdf=file.file_type==="application/pdf";
  const download=button(pdf ? "Download PDF" : "Download file",async ()=>{
    try {
      const response=await authFetch(url,{signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw Object.assign(new Error(),{status:response.status});
      const object=URL.createObjectURL(await response.blob());
      const anchor=link(file.file_name,object);
      anchor.download=file.file_name;
      anchor.click();
      setTimeout(()=>URL.revokeObjectURL(object),30000);
    } catch(error) { status.textContent=message(error); }
  },"button button--quiet");
  actions.append(download,close);
  body.append(heading,status,actions);
  dialog.append(body);
  document.body.append(dialog);
  const controller=new AbortController();
  let object;
  dialog.addEventListener("cancel",event=>{event.preventDefault(); dismiss();});
  dialog.addEventListener("close",()=>{
    controller.abort();
    if (object) URL.revokeObjectURL(object);
    dialog.remove();
  },{once:true});
  openDialog(dialog,trigger);
  const image=element("img",null,"attachment-preview-image");
  image.hidden=true;
  const controls=element("div",null,"actions attachment-page-controls");
  controls.hidden=true;
  let page=1, pages=1;
  const previous=button("Previous page",()=>void render(page-1));
  const next=button("Next page",()=>void render(page+1));
  controls.append(previous,next);
  actions.before(image,controls);
  image.addEventListener("error",()=>{status.textContent="This image could not be displayed."; image.hidden=true;});
  async function render(number) {
    previous.disabled=next.disabled=true;
    status.textContent="Loading preview…";
    try {
      const result=await fetchPreview(url,AbortSignal.any([controller.signal,AbortSignal.timeout(15000)]),{page:number});
      if (controller.signal.aborted) return;
      if (object) URL.revokeObjectURL(object);
      object=URL.createObjectURL(result.blob);
      page=number;
      pages=result.pages || 1;
      image.alt=pdf ? "Page "+page+" of "+file.file_name : file.file_name;
      image.src=object;
      image.hidden=false;
      controls.hidden=pages<2;
      status.textContent=pdf ? "Page "+page+" of "+pages : "";
    } catch(error) {
      if (!controller.signal.aborted) status.textContent=pdf && error.status===415
        ? "Safe PDF preview is unavailable. Choose Download PDF to open a copy."
        : "Preview unavailable. "+message(error);
    } finally {
      previous.disabled=page<=1;
      next.disabled=page>=pages;
    }
  }
  void render(1);
}

export function activityAttachments(parent, files, revisionUrl, signal) {
  if (!files?.length || !revisionUrl) return;
  const group=element("section",null,"flow attachment-group");
  const list=element("ul",null,"attachment-list");
  group.append(element("h3","Attachments"),list);
  const thumbnails=new Map();
  const observer=new IntersectionObserver(entries=>{
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const target=entry.target;
      observer.unobserve(target);
      const {url,owner}=thumbnails.get(target);
      thumbnails.delete(target);
      const timeout=AbortSignal.timeout(15000);
      fetchPreview(url,signal ? AbortSignal.any([signal,timeout]) : timeout,{thumbnail:true}).then(({blob})=>{
        if (!owner.isConnected || signal?.aborted) return;
        const image=element("img");
        image.alt="";
        const object=URL.createObjectURL(blob);
        const revoke=()=>URL.revokeObjectURL(object);
        image.addEventListener("load",revoke,{once:true});
        image.addEventListener("error",()=>{revoke(); image.remove();},{once:true});
        signal?.addEventListener("abort",revoke,{once:true});
        image.src=object;
        target.append(image);
      }).catch(()=>{});
    }
  });
  signal?.addEventListener("abort",()=>{observer.disconnect(); thumbnails.clear();},{once:true});
  for (const file of files) {
    const url=revisionUrl+"/attachments/"+file.id;
    const media=element("span",null,"attachment-thumbnail");
    media.setAttribute("aria-hidden","true");
    media.append(icon("forms"));
    const tile=button(null,event=>openPreview(event.currentTarget,file,url),"attachment-tile");
    tile.setAttribute("aria-haspopup","dialog");
    tile.title=file.file_name;
    const details=element("span",null,"attachment-label");
    details.append(element("strong",file.file_name),element("small",file.file_type==="application/pdf" ? "PDF" : "Image"));
    tile.append(media,details,icon("right"));
    const item=element("li");
    item.append(tile);
    list.append(item);
    if (imageTypes.has(file.file_type) || file.file_type==="application/pdf") {
      thumbnails.set(media,{url,owner:tile});
      observer.observe(media);
    }
  }
  parent.append(group);
}
