import { action, button, byId, element, field, formFor, message, request } from "../core/workspace-ui.js";
import { dialogLoading, workspaceDialog } from "../components/workspace-dialog.js";
import { activityEditor, guardDraftDialog } from "./activity-editor.js";
import { activityDetails, revisionURL } from "./workspace-activity-details.js";

function renderDraft(content, signal, closer, row, refresh) {
  content.replaceChildren();
  if (row.status!=="DRAFT") {
    content.append(element("p","This activity is no longer a draft."));
    return;
  }
  byId("workspace-detail-title").textContent="Edit draft";
  const editor=activityEditor(content,row.club_id,row);
  guardDraftDialog(closer,signal,editor);
  refresh?.();
  if (row.attachments?.items.length) {
    const attachments={attachments:row.attachments};
    activityDetails(content,attachments,revisionURL(row),signal);
  }
  const upload=formFor(content,"Upload attachment");
  field(upload,"file","Attachment (PDF, PNG or JPEG)","file").accept=".pdf,.png,.jpg,.jpeg";
  action(upload,"Upload attachment",()=>({
    url:revisionURL(row)+"/attachments",body:new FormData(upload),replay:true,
    complete:file=>{
      upload.reset();
      activityDetails(upload,{attachments:{items:[file]}},revisionURL(row));
    },
  }));
}

export function openActivityDraft(trigger, row, refresh) {
  workspaceDialog(trigger,"Edit draft",async (content,signal,closer)=>{
    dialogLoading(content);
    const draft=await request(revisionURL(row));
    if (!signal.aborted) renderDraft(content,signal,closer,{...draft,club_id:row.club_id},refresh);
  });
}

export function draftList(trigger, club, refresh) {
  workspaceDialog(trigger,"Activity drafts",async (content,signal,closer)=>{
    const loading=dialogLoading(content);
    const list=element("div",null,"record-list");
    let cursor=null;
    const more=button("Load more drafts",()=>void load());
    more.hidden=true;
    content.append(list,more);
    async function load() {
      more.disabled=true;
      try {
        const base="/workspace/clubs/"+club+"/drafts";
        const page=await request(cursor ? base+"?after="+encodeURIComponent(cursor) : base);
        if (signal.aborted) return;
        loading.textContent="";
        for (const row of page.items) {
          const item=element("article",null,"compact-row");
          const copy=element("div",null,"row-content");
          const date=new Date(row.last_saved_at);
          const label=row.has_save_timestamp || !row.edit_version ? "Last saved " : "Created ";
          copy.append(element("h3",row.title || "Untitled draft"),element("p",label+date.toLocaleString(),"record-meta"));
          const resume=button("Resume editing",async ()=>{
            resume.disabled=true;
            loading.textContent="Loading draft…";
            try {
              const draft=await request(revisionURL({...row,club_id:club}));
              if (signal.aborted) return;
              renderDraft(content,signal,closer,{...draft,club_id:club},refresh);
              content.querySelector("input")?.focus();
            } catch(error) {
              loading.textContent=message(error);
              resume.disabled=false;
            }
          });
          if (row.title) resume.setAttribute("aria-label","Resume editing "+row.title);
          item.append(copy,resume);
          list.append(item);
        }
        cursor=page.next_cursor;
        more.hidden=!cursor;
        more.textContent="Load more drafts";
        if (!list.childElementCount) loading.textContent="There are no saved drafts.";
      } catch(error) {
        if (signal.aborted) return;
        loading.textContent=message(error);
        more.textContent="Retry loading drafts";
        more.hidden=false;
      } finally { more.disabled=false; }
    }
    await load();
  });
}

export async function showCreatedDraft(content, signal, closer, club, row, refresh) {
  content.replaceChildren();
  const loading=dialogLoading(content);
  try {
    const draft=await request(revisionURL({...row,club_id:club}));
    if (signal.aborted) return;
    renderDraft(content,signal,closer,{...draft,club_id:club},refresh);
    content.querySelector("input")?.focus();
  } catch(error) {
    if (signal.aborted) return;
    refresh?.();
    loading.textContent="Draft saved. Open Drafts to resume editing. "+message(error);
  }
}
