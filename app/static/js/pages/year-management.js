import { authFetch } from "../session.js";
import { action, button, element, field, formFor, link, message, paged, pageURL, readable, record, request, section } from "../core/workspace-ui.js";
import { identifier, withCursor } from "./workspace-records.js";

export async function manageYear() {
  const id=identifier("year"), base="/academic-years/"+id;
  const year=await request("/workspace/years/"+id);
  const parent=section(year.name);
  record(parent,readable(year.status),year.start_date+" – "+year.end_date);
  let archive;
  const feedback=element("p");feedback.setAttribute("role","status");
  parent.append(button("Download year export",async event=>{
    const trigger=event.currentTarget;trigger.disabled=true;
    try {
      const response=await authFetch(base+"/export",{method:"POST",signal:AbortSignal.timeout(90000)});
      if(!response.ok) throw Object.assign(new Error(),{status:response.status});
      const url=URL.createObjectURL(await response.blob());
      const a=link("Download",url); a.download="academic-year-"+id+".zip";a.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
      feedback.textContent="Export downloaded.";
      if(archive) archive.hidden=false;
    } catch(error) { feedback.textContent=message(error); }
    finally { trigger.disabled=false; }
  }),feedback);
  if(year.status==="ACTIVE") {
    const readiness=await request(base+"/closure-readiness");
    record(parent,"Closure readiness",readiness.pending_review_blocker_count+" pending reviews · "+readable(readiness.window_status));
    if(readiness.completion_deadline_at) {
      parent.append(element("p","Completion deadline · "+new Date(readiness.completion_deadline_at).toLocaleString()));
    }
    const alerts=await request(withCursor(base+"/pending-review-alerts?include_outside_window=true","alerts_after"));
    paged(section("Pending review monitoring"),alerts,(panel,row)=>{
      record(panel,row.club_name,row.needs_attention?"Needs administrator attention":"Awaiting teacher review").append(
        link("Manage representatives",pageURL("club",{club:row.club_id})));
    },"alerts_after");
    if(readiness.can_confirm) {
      const form=formFor(parent,"Confirm year closure");
      action(form,"Confirm closure",()=>({url:base+"/confirm-closure",body:{request_id:readiness.closure_request_id},
        confirm:"Close "+year.name+" and finalize the academic year?"}));
    }
    if(["EXPIRED","FINALIZED"].includes(readiness.window_status)) return;
    const candidates=await request(withCursor(base+"/rollover-candidates"));
    paged(section("Carry clubs forward"),candidates,(p,c)=>{
      const row=record(p,c.name,c.source_academic_year_name);
      if(c.already_carried_forward) row.append(element("p","Already carried forward."));
      else action(formFor(row,"Carry club forward"),"Carry club forward",()=>({url:base+"/rollover-clubs",body:{source_club_ids:[c.source_club_id]},replay:true,
        confirm:"Carry "+c.name+" forward into "+year.name+"?"}));
    });
  } else {
    parent.append(link("Browse year publications",pageURL("history",{year:id})));
    if(year.status==="CLOSED") {
      const form=formFor(parent,"Archive academic year");
      archive=form; form.hidden=!year.exported;
      field(form,"saved","I have saved the final export","checkbox");
      action(form,"Archive year",()=>({url:base+"/archive",body:{export_saved:true},replay:true,confirm:"Archive "+year.name+" after saving its final export?"}));
    }
  }
}
