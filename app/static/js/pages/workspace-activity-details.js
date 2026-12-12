import { button, element, message, request } from "../core/workspace-ui.js";
import { applyStatusStyle, clubSymbol, dateLabel, icon } from "../components/workspace-cards.js";
import { activityAttachments } from "../components/activity-attachments.js";
import { dialogLoading, workspaceDialog } from "../components/workspace-dialog.js";

export const revisionURL = row => "/clubs/" + row.club_id + "/activities/" + row.activity_id + "/revisions/" + row.revision_id;

export function activityDetails(parent, data, url, signal, detailsUrl = url) {
  if (data.club_name) {
    const identity=element("p",null,"activity-details-identity record-meta");
    identity.append(clubSymbol(data),element("span",data.club_name));
    parent.append(identity);
  }
  const meta=[dateLabel(data.activity_date),data.category].filter(Boolean).join(" · ");
  if (meta) parent.append(element("p",meta,"record-meta"));
  if (data.description) parent.append(element("p",data.description,"activity-description"));
  activityAttachments(parent,data.attachments?.items,url,signal);
  if (data.attachments?.next_cursor) {
    let cursor=data.attachments.next_cursor;
    const status=element("p",null,"feedback");
    status.setAttribute("role","status");
    const more=button("Load more attachments",async ()=>{
      more.disabled=true;
      try {
        const detail=await request(detailsUrl+"?"+new URLSearchParams({attachments_after:cursor}));
        if (signal?.aborted) return;
        activityAttachments(parent,detail.attachments.items,url,signal);
        cursor=detail.attachments.next_cursor;
        parent.append(more,status);
        more.hidden=!cursor;
        status.textContent="";
      } catch(error) {status.textContent=message(error);}
      finally {more.disabled=false;}
    });
    parent.append(more,status);
  }
}

export function publicationDialog(trigger, row, representative = false, actions) {
  workspaceDialog(trigger, row.title, async (content, signal, closer) => {
    const url=revisionURL(row);
    const loading=dialogLoading(content);
    const detailsUrl=url+(representative ? "" : "/publication");
    const detail=await request(detailsUrl);
    if (signal.aborted) return;
    loading.remove();
    activityDetails(content,detail,url,signal,detailsUrl);
    if (row.current_publication_id) {
      if (row.status==="PENDING") {
        const status=element("span","Update awaiting approval","status-pill");
        applyStatusStyle(status,"CHANGES_REQUESTED");
        content.append(status);
      }
      content.append(element("p","The previously approved version remains published.","record-meta"));
      publishedVersion(content,row,signal);
    }
    actions?.(content,signal,closer);
  });
}

export function publishedVersion(parent,row,signal,prefix="") {
  const accordion=element("div",null,"published-version");
  const panel=element("div",null,"published-version-panel");
  panel.id="published-version-"+row.current_publication_id;
  panel.inert=true;
  panel.setAttribute("aria-hidden","true");
  const body=element("div",null,"published-version-body");
  const detail=element("div",null,"published-version-detail");
  body.append(detail);
  panel.append(body);
  let loading=false, loaded=false;
  const toggle=button("",async ()=>{
    const open=toggle.getAttribute("aria-expanded")!=="true";
    toggle.setAttribute("aria-expanded",String(open));
    panel.inert=!open;
    panel.setAttribute("aria-hidden",String(!open));
    if (!open || loading || loaded) return;
    loading=true;
    detail.replaceChildren();
    const status=dialogLoading(detail);
    try {
      const publicationUrl=prefix+revisionURL({...row,revision_id:row.current_publication_id});
      const detailsUrl=publicationUrl+(prefix ? "" : "/publication");
      const current=await request(detailsUrl);
      if (!current.is_published && prefix) throw new Error("Publication changed");
      if (signal.aborted) return;
      status.remove();
      detail.append(element("h3",current.title));
      activityDetails(detail,current,publicationUrl,signal,detailsUrl);
      loaded=true;
    } catch {
      status.textContent="The current publication could not be loaded. Reopen to try again.";
    } finally { loading=false; }
  },"published-version-toggle");
  toggle.setAttribute("aria-expanded","false");
  toggle.setAttribute("aria-controls",panel.id);
  const title=element("strong","Currently published version");
  title.id=panel.id+"-title";
  const help=element("span","See what other students can view.");
  help.id=panel.id+"-help";
  toggle.setAttribute("aria-labelledby",title.id);
  toggle.setAttribute("aria-describedby",help.id);
  const copy=element("span",null,"published-version-copy");
  copy.append(title,help);
  toggle.append(icon("eye"),copy,icon("chevron"));
  accordion.append(toggle,panel);
  parent.append(accordion);
}
