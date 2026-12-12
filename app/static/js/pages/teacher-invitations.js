import { closeDialog } from "../core/layout.js";
import { action, button, element, formFor, message, request } from "../core/workspace-ui.js";
import { clubSymbol, dateLabel } from "../components/workspace-cards.js";
import { notificationCountChanged } from "../components/notification-receipts.js";
import { successFeedback } from "../components/success-feedback.js";
import { dialogLoading, workspaceDialog } from "../components/workspace-dialog.js";

export async function invitationPanel(panel, refreshClubs) {
  const heading=panel.querySelector("h2");
  heading.tabIndex=-1;
  const feedback=successFeedback();
  const list=element("div",null,"flow");
  const status=element("p",null,"feedback");
  status.setAttribute("role","status");
  const more=button("Show more invitations",()=>void load());
  const loading=dialogLoading(panel);
  panel.append(feedback.region,list,status,more);
  more.hidden=true;
  let cursor;
  const seen=new Set();

  async function load() {
    more.disabled=true;
    try {
      const params=new URLSearchParams({limit:"3"});
      if (cursor) params.set("after",cursor);
      const data=await request("/workspace/teacher-invitations?"+params);
      data.items.forEach(add);
      cursor=data.next_cursor;
      more.textContent="Show more invitations";
      more.hidden=!cursor;
      if (!cursor && document.activeElement===more) heading.focus({preventScroll:true});
      emptyState();
    } catch(error) {
      status.textContent=message(error);
      more.textContent="Retry invitations";
      more.hidden=false;
    } finally {
      loading.remove();
      more.disabled=false;
    }
  }
  function emptyState() {
    status.textContent=list.childElementCount || cursor ? "" : "No pending invitations. New club invitations will appear here.";
  }
  function add(invite) {
    if (seen.has(invite.membership_id)) return;
    seen.add(invite.membership_id);
    const row=element("article",null,"compact-row teacher-work-row");
    const copy=element("div",null,"row-content");
    copy.append(element("h3",invite.club_name),element("p","Invited "+dateLabel(invite.invited_at),"record-meta"));
    const view=button("View invitation",event=>{
      const dialog=workspaceDialog(event.currentTarget,invite.club_name,(parent,signal)=>{
        const identity=element("p",null,"activity-details-identity record-meta");
        identity.append(clubSymbol(invite),element("span",invite.category));
        parent.append(identity,element("p","You’re invited to represent this club as its teacher representative."));
        if (invite.description) parent.append(element("p",invite.description,"activity-description"));
        if (invite.student_name) parent.append(element("p","Student representative or applicant · "+invite.student_name,"record-meta"));
        parent.append(element("p","Invited "+dateLabel(invite.invited_at),"record-meta"));
        const actions=element("div",null,"teacher-review-actions");
        parent.append(actions);
        for (const [decision,label] of [["ACCEPT","Accept"],["DECLINE","Decline"]]) {
          const form=formFor(actions,label+" invitation");
          action(form,label,()=>({
            url:"/clubs/"+invite.club_id+"/teacher-invitation",
            body:{decision,membership_id:invite.membership_id}, replay:true,
            confirm:label+" the invitation to "+invite.club_name+"?",
            errorMessage:error=>[404,409].includes(error.status)
              ? error.detail?.code==="ACADEMIC_YEAR_COMPLETION_WINDOW_ENDED"
                ? "The academic-year completion window has ended."
                : "This invitation is no longer available. Refresh the list to check for a new invitation."
              : undefined,
            complete:()=>{
              if (!signal.aborted && dialog.open) closeDialog(dialog);
              row.remove();
              heading.focus({preventScroll:true});
              emptyState();
              feedback.show(decision==="ACCEPT" ? "Invitation accepted" : "Invitation declined");
              notificationCountChanged();
              if (decision==="ACCEPT") void refreshClubs().catch(error=>{
                status.textContent="Invitation accepted. Club information could not refresh. "+message(error);
              });
              if (!list.childElementCount && cursor) void load();
            },
          }));
          if (decision==="DECLINE") form.querySelector("button").className="button button--secondary";
        }
      });
      dialog.classList.add("clubs-workflow-dialog");
    });
    view.setAttribute("aria-haspopup","dialog");
    row.append(clubSymbol(invite),copy,view);
    list.append(row);
  }
  await load();
}
