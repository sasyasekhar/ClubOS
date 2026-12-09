import { authFetch } from "../session.js";
import { button, element, field, message } from "../core/workspace-ui.js";

export const profileImageURL = "/identity-images/profile/me";
export const clubImageURL = id => "/identity-images/clubs/" + encodeURIComponent(id);
const images = new Map();
const requests = new WeakMap();

function imageObject(url) {
  if (!images.has(url)) {
    const fetchImage = async () => {
      const response = await authFetch(url,{signal:AbortSignal.timeout(10000)});
      return response.ok ? URL.createObjectURL(await response.blob()) : null;
    };
    images.set(url,fetchImage().catch(()=>null));
  }
  return images.get(url);
}

export function displayIdentityImage(target,url) {
  target.dataset.imageSource=url;
  const result=imageObject(url);
  requests.set(target,result);
  return result.then(src=>{
    if (requests.get(target)!==result) return Boolean(src);
    target.querySelector(".identity-image")?.remove();
    if (src) {
      const image=element("img",null,"identity-image");
      image.alt="";
      image.src=src;
      target.append(image);
    }
    target.classList.toggle("has-image",Boolean(src));
    return Boolean(src);
  });
}

function refreshImage(url) {
  const previous=images.get(url);
  images.delete(url);
  for (const target of document.querySelectorAll("[data-image-source]")) {
    if (target.dataset.imageSource===url) void displayIdentityImage(target,url);
  }
  void previous?.then(src=>{if(src) URL.revokeObjectURL(src);});
}

export function identityImageEditor(parent, url, label, fallback) {
  const form=element("form",null,"flow image-editor");
  form.setAttribute("aria-label",label+" editor");
  const picture=element("div",null,"identity-image-preview");
  picture.append(fallback);
  const canvas=element("canvas",null,"identity-crop");
  canvas.width=canvas.height=192;
  canvas.setAttribute("role","img");
  canvas.setAttribute("aria-label","Circular crop preview");
  canvas.hidden=true;
  form.append(picture,canvas);
  const file=field(form,"image","Choose "+label.toLowerCase(),"file",{optional:true});
  file.accept="image/jpeg,image/png";
  const crop=element("fieldset",null,"flow-tight image-crop-controls");
  crop.hidden=true;
  crop.append(element("legend","Adjust crop"));
  const controls={};
  for (const [name,title,min,max,value] of [["zoom","Zoom",100,300,100],["x","Horizontal position",0,100,50],
      ["y","Vertical position",0,100,50]]) {
    const input=field(crop,name,title,"range",{optional:true,value});
    input.min=min;
    input.max=max;
    controls[name]=input;
  }
  const status=element("p",null,"feedback");
  status.setAttribute("role","status");
  const progress=element("progress",null,"image-upload-progress");
  progress.setAttribute("aria-label","Image upload and scan progress");
  progress.hidden=true;
  const actions=element("div",null,"actions");
  const save=button("Save "+label.toLowerCase(),()=>void mutate("PUT"),"button button--primary");
  const remove=button("Remove "+label.toLowerCase(),()=>void mutate("DELETE"));
  remove.hidden=true;
  save.disabled=true;
  actions.append(save,remove);
  form.append(crop,progress,status,actions);
  form.addEventListener("submit",event=>event.preventDefault());
  parent.append(form);
  let bitmap, selected, pending, generation=0, busy=false;

  function feedback(copy,tone) {
    status.textContent=copy;
    if (tone) status.dataset.tone=tone;
    else delete status.dataset.tone;
  }
  const draw=()=>{
    if (!bitmap) return;
    const side=Math.min(bitmap.width,bitmap.height)*100/Number(controls.zoom.value);
    const left=(bitmap.width-side)*Number(controls.x.value)/100;
    const top=(bitmap.height-side)*Number(controls.y.value)/100;
    const context=canvas.getContext("2d");
    context.clearRect(0,0,192,192);
    context.drawImage(bitmap,left,top,side,side,0,0,192,192);
  };
  crop.addEventListener("input",()=>{pending=undefined;draw();});
  function reset() {
    bitmap?.close();
    bitmap=selected=pending=undefined;
    crop.hidden=canvas.hidden=true;
    picture.hidden=false;
    save.disabled=true;
    controls.x.value=controls.y.value=50;
    controls.zoom.value=100;
  }
  file.addEventListener("change",async ()=>{
    const ticket=++generation;
    reset();
    const image=file.files[0];
    if (!image) return;
    if (!["image/jpeg","image/png"].includes(image.type)) return feedback("Choose a JPEG or PNG image.","danger");
    if (image.size>2*1024*1024) return feedback("Choose an image no larger than 2 MiB.","danger");
    feedback("Preparing crop preview…");
    try {
      const decoded=await createImageBitmap(image);
      if (ticket!==generation) { decoded.close(); return; }
      if (Math.max(decoded.width,decoded.height)>4096 || decoded.width*decoded.height>12000000) {
        decoded.close();
        return feedback("Use an image no larger than 4096 pixels per side and 12 megapixels.","danger");
      }
      bitmap=decoded;
      selected=image;
      picture.hidden=true;
      crop.hidden=canvas.hidden=false;
      save.disabled=false;
      draw();
      feedback("");
    } catch {
      if (ticket===generation) feedback("This image could not be opened.","danger");
    }
  });
  async function mutate(method) {
    if (busy || (method==="PUT" && !selected)) return;
    busy=true;
    file.disabled=crop.disabled=save.disabled=remove.disabled=true;
    pending = pending?.method===method ? pending : {method,key:crypto.randomUUID()};
    progress.hidden=method!=="PUT";
    feedback(method==="PUT" ? "Uploading and scanning image…" : "Removing image…");
    try {
      const params=new URLSearchParams(Object.entries(controls).map(([key,input])=>[key,input.value]));
      const response=await authFetch(method==="PUT" ? url+"?"+params : url,{
        method,signal:AbortSignal.timeout(30000),headers:{"Idempotency-Key":pending.key,
          ...(method==="PUT" && {"Content-Type":selected.type})},
        body:method==="PUT" ? selected : undefined,
      });
      if (!response.ok) {
        const error=await response.json().catch(()=>null);
        const detail=typeof error?.detail==="string" ? error.detail : message({status:response.status});
        throw new Error(detail);
      }
      reset();
      file.value="";
      refreshImage(url);
      remove.hidden=method==="DELETE";
      feedback(method==="PUT" ? label+" saved." : label+" removed.","success");
    } catch(error) {
      feedback(error.message || "The image could not be saved. Try again.","danger");
    } finally {
      busy=false;
      progress.hidden=true;
      file.disabled=crop.disabled=remove.disabled=false;
      save.disabled=!selected;
    }
  }
  void displayIdentityImage(picture,url).then(found=>{if (!busy) remove.hidden=!found;});
  return () => { generation++; bitmap?.close(); };
}
