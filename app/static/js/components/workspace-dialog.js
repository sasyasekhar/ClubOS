import { openDialog } from "../core/layout.js";
import { byId, element, message } from "../core/workspace-ui.js";

export function workspaceDialog(trigger, title, render) {
  const dialog = byId("workspace-detail");
  dialog.classList.remove("clubs-workflow-dialog");
  const content = byId("workspace-detail-content");
  const closer = dialog.querySelector("[data-close-dialog]");
  byId("workspace-detail-title").textContent = title;
  content.replaceChildren();
  dialog.scrollTop = 0;
  const controller = new AbortController();
  const onClose = () => {
    if (dialog.open) return;
    controller.abort();
    content.replaceChildren();
    dialog.removeEventListener("close", onClose);
  };
  dialog.addEventListener("close", onClose);
  openDialog(dialog, trigger);
  void Promise.resolve().then(() => render(content, controller.signal, closer)).catch(error => {
    if (!controller.signal.aborted) {
      const feedback = element("p", message(error));
      feedback.setAttribute("role", "status");
      content.replaceChildren(feedback);
    }
  });
  return dialog;
}

export function dialogLoading(parent) {
  const loading = element("p", "Loading…", "feedback");
  loading.setAttribute("role", "status");
  parent.append(loading);
  return loading;
}
