import { closeDialog } from "../core/layout.js";
import { byId, button, element, link, message, pageURL, query, request, section } from "../core/workspace-ui.js";
import { applyStatusStyle, clubSymbol, dateLabel, icon } from "../components/workspace-cards.js";
import { dialogLoading, workspaceDialog } from "../components/workspace-dialog.js";
import { activityEditor, saveBeforeLeaving } from "./activity-editor.js";
import { activityDetails, revisionURL } from "./workspace-activity-details.js";

const tabs = [
  ["activities", "Activities", ["PENDING", "APPROVED", "CHANGES_REQUESTED", "REJECTED"]],
  ["clubs", "Clubs", ["PENDING", "ACTIVE", "CHANGES_REQUESTED", "REJECTED"]],
  ["positions", "Position", ["PENDING", "SELECTED", "CHANGES_REQUESTED", "REJECTED"]],
];
const headings = {
  PENDING:"Yet to be reviewed", APPROVED:"Approved", ACTIVE:"Approved", SELECTED:"Selected",
  CHANGES_REQUESTED:"Needs changes", REJECTED:"Rejected",
};
const emptySection = {
  PENDING:"Nothing is waiting for review.",
  APPROVED:"There are no unread approvals.",
  ACTIVE:"There are no unread approvals.",
  SELECTED:"There are no unread selections.",
  CHANGES_REQUESTED:"There are no corrections to make.",
  REJECTED:"There are no unread rejections.",
};
const finalStatuses = ["APPROVED", "ACTIVE", "SELECTED", "REJECTED"];

export function correctionModal(trigger, row) {
  const url = revisionURL(row);
  workspaceDialog(trigger, "Make changes", async (content, signal, closer) => {
    const loading = dialogLoading(content);
    const source = await request(url);
    if (signal.aborted) return;
    const draft = source.correction_draft_id
      ? await request(revisionURL({...row, revision_id:source.correction_draft_id}))
      : source;
    if (signal.aborted) return;
    loading.remove();
    content.append(element("h3", row.title));
    const review = source.reviews.items.find(item => item.decision === "CHANGES_REQUESTED");
    feedback(content, {...row, comments:row.comments || review?.comments});
    if (source.correction_draft_id && draft.status !== "DRAFT") {
      content.append(element("p", "This correction was already submitted. Refresh to see the latest status."));
      return;
    }
    const fields = {title:source.title, description:source.description, activity_date:source.activity_date, category:source.category};
    const editor = activityEditor(content, row.club_id, draft, {
      correction:{id:row.revision_id, url:url+"/correct", fields},
    });
    const dialog = closer.closest("dialog");
    let closing = false;
    async function finish(event) {
      event.preventDefault();
      event.stopPropagation();
      if (closing) return;
      closing = true;
      try {
        if (await saveBeforeLeaving(closer)) closeDialog(dialog);
      } finally { closing = false; }
    }
    closer.addEventListener("click", finish, {signal});
    dialog.addEventListener("cancel", finish, {signal});
    signal.addEventListener("abort", editor.dispose, {once:true});
  });
}

function feedback(parent, row) {
  const copy = row.comments || row.deadline_reason;
  if (!copy && !row.reviewer) return;
  const details = element("section", null, "review-feedback flow");
  applyStatusStyle(details, row.status || (row.deadline_reason ? "REJECTED" : ""));
  details.append(element("h3", "Review feedback"));
  if (copy) details.append(element("p", copy, "activity-description"));
  if (row.reviewer) details.append(element("p", [row.reviewer, dateLabel(row.reviewed_at)].filter(Boolean).join(" · "), "record-meta"));
  parent.append(details);
}

function approvalDetail(trigger, tab, status, row) {
  workspaceDialog(trigger, row.title, async (content, signal) => {
    if (tab === "activities") {
      const loading = dialogLoading(content);
      const detail = await request(revisionURL(row));
      if (signal.aborted) return;
      loading.remove();
      activityDetails(content, detail, revisionURL(row));
    } else {
      if (row.description) content.append(element("p", row.description, "activity-description"));
      if (row.category) content.append(element("p", row.category, "record-meta"));
    }
    feedback(content, {...row, status});
    if (tab !== "activities") {
      const url = tab === "positions" ? pageURL("applications",{application:row.id}) : pageURL("club",{club:row.club_id});
      content.append(link(status === "CHANGES_REQUESTED" && tab === "clubs" ? "Revise club request" :
        tab === "positions" ? "View application" : "View club", url));
    }
  });
}

export function approvalsPage() {
  const root = byId("page-body"), statusLine = byId("page-status");
  const bar = element("div", null, "approval-tabs"), panel = element("div", null, "flow approval-panel");
  bar.setAttribute("role", "tablist");
  bar.setAttribute("aria-label", "Approval types");
  panel.id = "approval-panel";
  panel.setAttribute("role", "tabpanel");
  panel.tabIndex = 0;
  const loading = byId("loading").cloneNode(true);
  loading.removeAttribute("id");
  root.append(bar, panel);
  let active = tabs.findIndex(([name]) => name === query.get("tab"));
  if (active < 0) active = 0;
  let generation = 0;

  const controls = tabs.map(([name, label], index) => {
    const control = button(label, () => select(index), "approval-tab");
    control.id = "approval-tab-" + name;
    control.setAttribute("role", "tab");
    control.setAttribute("aria-controls", panel.id);
    bar.append(control);
    return control;
  });
  bar.addEventListener("keydown", event => {
    const destination = {ArrowRight:(active + 1) % tabs.length, ArrowLeft:(active + tabs.length - 1) % tabs.length,
      Home:0, End:tabs.length - 1}[event.key];
    if (destination === undefined) return;
    event.preventDefault();
    select(destination);
    controls[destination].focus();
  });
  window.addEventListener("popstate", () => {
    const name = new URLSearchParams(location.search).get("tab");
    select(Math.max(0, tabs.findIndex(([key]) => key === name)), false);
  });

  async function select(index, updateLocation = true) {
    const ticket = ++generation;
    active = index;
    const [tab,, statuses] = tabs[index];
    controls.forEach((control, position) => {
      control.tabIndex = position === index ? 0 : -1;
      control.setAttribute("aria-selected", String(position === index));
    });
    if (updateLocation && new URLSearchParams(location.search).get("tab") !== tab)
      history.pushState(null, "", pageURL("approvals",{tab}));
    statusLine.textContent = "";
    panel.setAttribute("aria-labelledby", controls[index].id);
    panel.setAttribute("aria-busy", "true");
    loading.hidden = false;
    panel.replaceChildren(loading);
    const url = "/workspace/approvals/" + tab;
    try {
      const data = await request(url);
      if (ticket !== generation) return;
      panel.replaceChildren();
      const tabEmpty = element("p", "There are no submissions or unread decisions in this tab.", "empty-state approval-empty");
      const updateEmpty = () => { tabEmpty.hidden = Boolean(panel.querySelector("article, [data-more]")); };
      panel.append(tabEmpty);
      for (const status of statuses) {
        const group = section(headings[status], panel);
        const symbol = applyStatusStyle(group,status);
        const heading = group.querySelector("h2");
        heading.prepend(icon(symbol));
        const list = element("div", null, "approval-list");
        const empty = element("p", emptySection[status], "empty-state");
        group.append(list, empty);
        let cursor = data[status].next_cursor;
        const updateSection = () => {
          more.hidden = !cursor;
          if (cursor) more.dataset.more = "";
          else delete more.dataset.more;
          empty.hidden = Boolean(list.childElementCount || cursor);
          updateEmpty();
        };
        const more = button("Load more", async () => {
          more.disabled = true;
          try {
            const next = (await request(url + "?" + new URLSearchParams({status,after:cursor})))[status];
            if (ticket !== generation) return;
            append(next.items);
            cursor = next.next_cursor;
            updateSection();
          } catch (error) {
            if (ticket === generation) statusLine.textContent = message(error);
          } finally { more.disabled = false; }
        });
        function append(items) {
          for (const row of items) {
            const card = element("article", null, "compact-row approval-row");
            const copy = element("div", null, "row-content");
            const actions = element("div", null, "actions");
            const title=element("h3", row.title, "approval-record-title");
            title.prepend(clubSymbol(row));
            copy.append(title);
            const meta = [row.club_name, dateLabel(row.submitted_at || row.activity_date)].filter(Boolean).join(" · ");
            if (meta) copy.append(element("p", meta));
            actions.append(button("View more", event => approvalDetail(event.currentTarget, tab, status, row), "button button--quiet"));
            if (tab === "activities" && status === "CHANGES_REQUESTED" && row.writable)
              actions.append(button("Make changes", event => correctionModal(event.currentTarget, row)));
            if (finalStatuses.includes(status) && row.event_key) {
              actions.append(button("Mark as read", async event => {
                const trigger = event.currentTarget;
                trigger.disabled = true;
                try {
                  await request("/notifications/" + row.event_key + "/read", {method:"POST"});
                  if (ticket !== generation) return;
                  const focusWasOnRow = card.contains(document.activeElement) || document.activeElement === document.body;
                  card.inert=true;
                  card.dataset.dismissing="";
                  const exits=card.getAnimations();
                  void Promise.allSettled(exits.map(animation=>animation.finished)).then(()=>{
                    card.remove();
                    updateSection();
                  });
                  if (focusWasOnRow) {
                    const target = list.querySelector("article:not([inert]) button") || group.querySelector("h2");
                    if (target.tagName === "H2") target.tabIndex = -1;
                    target.focus();
                  }
                  statusLine.textContent = row.title + " marked as read.";
                  document.dispatchEvent(new Event("clubos-notification-read"));
                } catch (error) {
                  if (ticket === generation) statusLine.textContent = message(error);
                  trigger.disabled = false;
                }
              }));
            }
            card.append(copy, actions);
            list.append(card);
          }
        }
        append(data[status].items);
        group.append(more);
        updateSection();
      }
    } catch (error) {
      if (ticket !== generation) return;
      statusLine.textContent = message(error);
      panel.replaceChildren(button("Retry loading approvals", () => select(index, false)));
    } finally {
      if (ticket === generation) panel.removeAttribute("aria-busy");
    }
  }
  void select(active, false);
}
