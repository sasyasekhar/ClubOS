import { openDialog } from "../core/layout.js";
import { publicAuthFetch, signIn } from "../session.js";

const byId = (id) => document.getElementById(id);
const status = byId("public-status");
const login = byId("login");
const register = byId("register");
const failure = (code) => ({
  401: "Your username or password is incorrect. Please check your details and try again.",
  403: "Registration is currently unavailable.",
  409: "Registration could not be completed. Check your details.",
  422: "Review your entries and the current terms.",
  429: "Too many attempts. Wait before trying again.",
  503: "ClubOS is temporarily unavailable. Please try again shortly.",
}[code] || "The request could not be confirmed. Check your connection.");

function onSubmit(form, submit) {
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (form.getAttribute("aria-busy") === "true") return;
    form.setAttribute("aria-busy", "true");
    status.textContent = "Please wait…";
    try { await submit(); }
    catch (error) { status.textContent = failure(error.status); }
    finally { form.removeAttribute("aria-busy"); }
  });
}
if (login) {
  if(location.search==="?deactivated=1") status.textContent="Your account has been deactivated. Personal-data erasure is pending.";
  if (location.search === "?expired=1") status.textContent = "Your session has expired. Log in again to continue.";
  onSubmit(login, async () => {
    await signIn(byId("identifier").value.trim(), byId("password").value);
    location.replace("/app");
  });
}
if (register) {
  const details = byId("account-fields");
  const first = byId("affiliation");
  const school = register.dataset.path === "school";
  const value = (id) => byId(id).value.trim();
  byId("username").minLength = 3;
  byId("password").minLength = 12;
  byId("full_name").minLength = 2;
  byId(school ? "school_name" : "school_code").minLength = school ? 2 : 4;
  function advance() {
    if (!register.reportValidity()) return;
    first.hidden = true;
    details.disabled = false;
    details.hidden = false;
    byId("full_name").focus();
  }
  byId("continue").addEventListener("click", advance);
  byId("back").addEventListener("click", () => {
    details.hidden = details.disabled = true;
    first.hidden = false;
    first.querySelector("input,select").focus();
  });
  onSubmit(register, async () => {
    if (details.hidden) { status.textContent = ""; advance(); return; }
    const role = school ? "school" : value("account_type").toLowerCase();
    if (!JSON.parse(register.dataset.available)[role]) {
      status.textContent = "Public registration is closed pending approval.";
      return;
    }
    const body = {
      username: value("username"), password: byId("password").value, email: value("email"),
      acceptance: { terms_accepted: byId("terms").checked, school_terms_accepted: school && byId("school-terms").checked,
        versions: JSON.parse(register.dataset.versions) },
      ...(school ? { school_name: value("school_name"), admin_full_name: value("full_name") }
        : { school_code: value("school_code"), full_name: value("full_name"), account_type: value("account_type") }),
    };
    const response = await publicAuthFetch(school ? "/auth/register-school" : "/auth/register", {
      method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body),
    });
    if (!response.ok) throw Object.assign(new Error(), { status: response.status });
    const result = await response.json();
    register.reset();
    register.hidden = true;
    status.textContent = school ? `School registered. Your school code is ${result.school_code}.` : "Your account is ready.";
    const link = document.createElement("a");
    link.href = "/login"; link.className = "button button--primary"; link.textContent = "Log in";
    status.after(link);
  });
}

for (const trigger of document.querySelectorAll("[data-legal-document]")) {
  trigger.addEventListener("click",async event=>{
    event.preventDefault();
    const dialog=document.getElementById("legal-document-dialog");
    dialog.classList.add("legal-dialog");
    dialog.querySelector("h2").textContent=trigger.textContent;
    const content=dialog.querySelector(".legal-document");
    content.dataset.source=trigger.href;
    content.textContent="Loading document…";
    openDialog(dialog,trigger);
    try {
      const response=await fetch(trigger.href);
      if(!response.ok) throw new Error();
      const documentPage=new DOMParser().parseFromString(await response.text(),"text/html");
      if(content.dataset.source!==trigger.href) return;
      const paragraphs=Array.from(documentPage.querySelectorAll("main p, main h2"),node=>{
        const copy=document.createElement(node.localName);
        copy.textContent=node.textContent;
        return copy;
      });
      content.replaceChildren(...paragraphs);
    } catch { if(content.dataset.source===trigger.href) content.textContent="The document could not be loaded. Close this window and try again."; }
  });
}
