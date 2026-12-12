import { authFetch } from "../session.js";
import { isCount, request } from "../core/workspace-ui.js";

const parameter = "notification";
let countRequest;

export function unreadCount() {
  countRequest ??= request("/notifications/unread-count").then(data=>data.unread_count);
  return countRequest;
}

export function notificationCountChanged() {
  countRequest=undefined;
  document.dispatchEvent(new Event("clubos-notification-read"));
}

export function notificationLink(item) {
  const url = new URL(item.href, location.origin);
  url.searchParams.set(parameter,item.event_key);
  return url.pathname + url.search;
}

export async function acknowledgeNotification(key, destination) {
  const path = key ? "/notifications/"+encodeURIComponent(key)+"/read" : "/notifications/read-all";
  const query = destination ? "?"+new URLSearchParams({destination}) : "";
  const response = await authFetch(path+query,{method:"POST",keepalive:Boolean(destination),signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Object.assign(new Error(),{status:response.status});
  const header = response.headers.get("X-ClubOS-Unread-Count");
  const parsed = /^\d+$/.test(header || "") ? Number(header) : null;
  const count = isCount(parsed) ? parsed : null;
  countRequest = count === null ? undefined : Promise.resolve(count);
  document.dispatchEvent(new Event("clubos-notification-read"));
  return count;
}

export async function acknowledgeOpenedNotification() {
  const url = new URL(location.href);
  const key = url.searchParams.get(parameter);
  if (!key) return;
  url.searchParams.delete(parameter);
  await acknowledgeNotification(key,url.pathname+url.search);
  history.replaceState(history.state,"",url);
}
