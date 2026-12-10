import { button, element, request } from "../core/workspace-ui.js";
import { applyStatusStyle, clubSymbol, dateLabel } from "../components/workspace-cards.js";
import { activityAttachments } from "../components/activity-attachments.js";
import { dialogLoading, workspaceDialog } from "../components/workspace-dialog.js";

export const revisionURL = row => "/clubs/" + row.club_id + "/activities/" + row.activity_id + "/revisions/" + row.revision_id;

export function activityDetails(parent, data, url, signal) {
  if (data.club_name) {
    const identity=element("p",null,"activity-details-identity record-meta");
    identity.append(clubSymbol(data),element("span",data.club_name));
    parent.append(identity);
  }
  const meta=[dateLabel(data.activity_date),data.category].filter(Boolean).join(" · ");
  if (meta) parent.append(element("p",meta,"record-meta"));
  if (data.description) parent.append(element("p",data.description,"activity-description"));
  activityAttachments(parent,data.attachments?.items,url,signal);
}

export function publicationDialog(trigger, row, representative = false, actions) {
  workspaceDialog(trigger, row.title, async (content, signal, closer) => {
    const url=revisionURL(row);
    const loading=dialogLoading(content);
    const detail=await request(url+(representative ? "" : "/publication"));
    if (signal.aborted) return;
    loading.remove();
    activityDetails(content,detail,url,signal);
    if (row.current_publication_id) {
      if (row.status==="PENDING") {
        const status=element("span","Update awaiting approval","status-pill");
        applyStatusStyle(status,"CHANGES_REQUESTED");
        content.append(status);
      }
      content.append(element("p","The previously approved version remains published.","record-meta"));
      const toggle=element("details",null,"disclosure");
      toggle.append(element("summary","Currently published version"));
      content.append(toggle);
      toggle.addEventListener("toggle",async ()=>{
        if (!toggle.open) return;
        const status=dialogLoading(toggle);
        try {
          const publicationUrl=revisionURL({...row,revision_id:row.current_publication_id});
          const current=await request(publicationUrl+"/publication");
          if (signal.aborted) return;
          status.remove();
          toggle.append(element("h3",current.title));
          activityDetails(toggle,current,publicationUrl,signal);
        } catch {
          status.textContent="The current publication could not be loaded.";
        }
      },{once:true});
    }
    actions?.(content,signal,closer);
  });
}
