import { authFetch } from "../session.js";
import { openDialog, closeDialog } from "./layout.js";

export const byId = (id) => document.getElementById(id);
export const query = new URLSearchParams(location.search);
export const pageURL = (page, params = {}) => "/app/" + page + (Object.keys(params).length ? "?" + new URLSearchParams(params) : "");
export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
export function link(label, href, style = "text-link") {
  const node = element("a", label, style);
  node.href = href;
  return node;
}
export function button(label, handler, style = "button button--secondary") {
  const node = element("button", label, style);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
}
export function section(title, parent = byId("page-body")) {
  const node = element("section", null, "panel");
  node.append(element("h2", title)); parent.append(node);
  return node;
}
export function record(parent, title, detail) {
  const node = element("div", null, "record");
  node.append(element("h3", title));
  if (detail) node.append(element("p", detail));
  parent.append(node);
  return node;
}
export const isCount = value => Number.isSafeInteger(value) && value >= 0;
export function countLabel(value, singular, plural = singular + "s") {
  return isCount(value) ? value + " " + (value === 1 ? singular : plural) : null;
}
export const readable = (value) => String(value ?? "").toLowerCase().replaceAll("_", " ");
export function message(error) {
  return ({401:"Your session has expired.",403:"Your account cannot perform this action.",
    404:"This record is unavailable.",409:"The record has changed or this action is unavailable in its current state.",
    410:"The recovery period has ended.",413:"Choose a smaller file.",415:"Choose a supported file type.",
    422:"Check the required fields, dates and file requirements.",429:"Please wait before trying again.",
    503:"ClubOS is temporarily unavailable."})[error.status] || "The connection was interrupted.";
}
export async function request(url, options = {}) {
  const response = await authFetch(url, { signal:AbortSignal.timeout(15000), ...options });
  if (!response.ok) {
    const payload = await response.json().catch(()=>null);
    throw Object.assign(new Error(), {status:response.status, detail:payload?.detail});
  }
  return response.status === 204 ? null : response.json();
}
export function paged(parent, data, render, cursor = "after") {
  const rows = Array.isArray(data) ? data : data.items;
  if (!rows.length) parent.append(element("p","You’re all caught up.","empty-state"));
  for (const item of rows) render(parent,item);
  if (data.next_cursor) {
    const params = new URLSearchParams(location.search);
    params.set(cursor,data.next_cursor);
    parent.append(link("Next page",location.pathname + "?" + params,"button button--secondary"));
  }
}
let fieldNumber = 0;
export function field(form, name, label, type = "text", options = {}) {
  const wrapper = element("div",null,"field");
  const caption = element("label",label);
  caption.htmlFor = "workspace-field-" + ++fieldNumber;
  wrapper.append(caption);
  const input = element(type === "textarea" || type === "select" ? type : "input");
  if (input.tagName === "INPUT") input.type = type;
  input.id = caption.htmlFor;
  input.name = name; input.required = !options.optional;
  if (options.max) input.maxLength = options.max;
  if (options.min) input.minLength = options.min;
  if (type === "select") {
    input.add(new Option("Choose an option",""));
    for (const [value,text] of options.choices) input.add(new Option(text,value));
  }
  if (options.value != null) input.value = options.value;
  wrapper.append(input); form.append(wrapper);
  return input;
}
export function formFor(parent, title) {
  const form = element("form",null,"flow");
  form.method = "post"; form.setAttribute("aria-label",title);
  parent.append(form); return form;
}

export function ask(copy, label, trigger) {
  const dialog = byId("confirm-operation");
  byId("confirmation-copy").textContent = copy;
  const confirm = dialog.querySelector("[data-confirm]");
  confirm.textContent = label;
  return new Promise(resolve => {
    let accepted = false;
    function accept() { accepted = true; closeDialog(dialog,trigger); }
    confirm.addEventListener("click",accept);
    dialog.addEventListener("close", () => {
      confirm.removeEventListener("click",accept); resolve(accepted);
    },{once:true});
    openDialog(dialog,trigger);
  });
}

// Bind retries to the same payload. Uncertain non-replayable writes require a fresh read.
export function action(form, label, prepare) {
  const submit = element("button",label,"button button--primary");
  submit.type = "submit";
  const result = element("p",null,"feedback");
  result.setAttribute("role","status"); form.append(submit,result);
  let pending, busy = false;
  form.addEventListener("submit",async event => {
    event.preventDefault();
    if (busy) return;
    busy = true;
    let operation;
    try {
      operation = pending || prepare(Object.fromEntries(new FormData(form)), form);
      if (!operation || !form.reportValidity()) return;
      if (!pending && operation.confirm && !(await ask(operation.confirm,label,submit))) return;
      pending = operation;
      operation.key ??= crypto.randomUUID();
      const multipart = operation.body instanceof FormData;
      submit.disabled = true;
      result.textContent = "Saving…";
      const data = await request(operation.url, {
        method:operation.method || "POST",
        headers:{"Idempotency-Key":operation.key,...(!multipart && operation.body ? {"Content-Type":"application/json"} : {})},
        body:multipart ? operation.body : JSON.stringify(operation.body),
      });
      pending = undefined;
      if (operation.complete) {
        result.textContent="";
        operation.complete(data);
      } else {
        location.replace(operation.next?.(data) || location.href);
      }
    } catch (error) {
      const uncertain = !error.status || error.status >= 500;
      result.textContent = operation?.errorMessage?.(error) || message(error);
      if (!uncertain) pending = undefined;
      else {
        for (const control of form.elements) if (control !== submit) control.disabled = true;
        if (pending?.replay) {
          result.textContent += " The outcome is unknown. Retry the same request.";
          submit.textContent = "Retry original request";
        } else {
          result.textContent += " Refresh to check the outcome before another attempt.";
          submit.hidden = true;
        }
      }
    } finally { busy = false; submit.disabled = false; }
  });
}
