import { element } from "../core/workspace-ui.js";

export function successFeedback(extraClass = "") {
  const region = element("div",null,("success-feedback-region "+extraClass).trim());
  const announcement = element("div");
  announcement.setAttribute("role","status");
  announcement.setAttribute("aria-atomic","true");
  region.append(announcement);
  let timer, removal, notice;
  function show(copy) {
    clearTimeout(timer);
    clearTimeout(removal);
    notice?.remove();
    notice=element("div",null,"success-feedback");
    const contents=element("div",null,"success-feedback-contents");
    const mark=element("span","✓","success-feedback-mark");
    mark.setAttribute("aria-hidden","true");
    contents.append(mark,element("span",copy));
    notice.append(contents);
    announcement.append(notice);
    timer=setTimeout(()=>{
      notice.classList.add("is-dismissing");
      removal=setTimeout(()=>notice.remove(),250);
    },3000);
  }
  return {region,show};
}
