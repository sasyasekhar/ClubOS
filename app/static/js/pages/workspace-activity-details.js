import { authFetch } from "../session.js";
import { button, element, link, message, request } from "../core/workspace-ui.js";
import { dateLabel } from "../components/workspace-cards.js";
import { dialogLoading, workspaceDialog } from "../components/workspace-dialog.js";

export const revisionURL = row => "/clubs/" + row.club_id + "/activities/" + row.activity_id + "/revisions/" + row.revision_id;

export function activityDetails(parent, data, url) {
  const meta = [data.club_name, dateLabel(data.activity_date), data.category].filter(Boolean).join(" · ");
  if (meta) parent.append(element("p", meta, "record-meta"));
  if (data.description) parent.append(element("p", data.description, "activity-description"));
  if (!data.attachments?.items.length) return;
  const files = element("div", null, "flow");
  const status = element("p", null, "feedback");
  status.setAttribute("role", "status");
  files.append(element("h3", "Attachments"));
  for (const file of data.attachments.items) {
    files.append(button(file.file_name, async () => {
      try {
        const response = await authFetch(url + "/attachments/" + file.id);
        if (!response.ok) throw Object.assign(new Error(), {status:response.status});
        const object = URL.createObjectURL(await response.blob());
        const download = link(file.file_name, object);
        download.download = file.file_name;
        download.click();
        setTimeout(() => URL.revokeObjectURL(object), 30000);
      } catch (error) { status.textContent = message(error); }
    }, "button button--secondary"));
  }
  files.append(status);
  parent.append(files);
}

export function publicationDialog(trigger, row, representative = false, actions) {
  workspaceDialog(trigger, row.title, async (content, signal, closer) => {
    const url = revisionURL(row);
    if (!representative) {
      activityDetails(content, row);
      return;
    }
    const loading = dialogLoading(content);
    const detail = await request(url);
    if (signal.aborted) return;
    loading.remove();
    activityDetails(content, detail, url);
    actions?.(content,signal,closer);
  });
}
