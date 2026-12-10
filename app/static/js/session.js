import { apiFetch } from "./core/api.js";

const KEY = "clubos_tab_key";
let signingOut = false;

export async function signIn(identifier, password) {
  const response = await publicAuthFetch("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier, password })
  });

  if (!response.ok) throw Object.assign(new Error("Login failed"), { status: response.status });

  const data = await response.json();
  sessionStorage.setItem(KEY, data.tab_key);
  return data.account;
}

// Send an existing tab binding on public auth operations so the backend can enforce impersonation restrictions.
export function publicAuthFetch(url, options) {
  const headers = new Headers(options.headers);
  const key = sessionStorage.getItem(KEY);
  if (key) headers.set("X-ClubOS-Tab", key);
  return apiFetch(url, { signal: AbortSignal.timeout(15000), ...options, headers });
}

export async function authFetch(url, options = {}) {
  const key = sessionStorage.getItem(KEY);
  if (!key) throw Object.assign(new Error("Login required"), { status: 401 });

  const headers = new Headers(options.headers);
  headers.set("X-ClubOS-Tab", key);

  const response = await apiFetch(url, { ...options, headers });

  if (response.status === 401 && !signingOut && sessionStorage.getItem(KEY) === key) {
    sessionStorage.removeItem(KEY);
    window.dispatchEvent(new Event("clubos-session-expired"));
  }

  return response;
}

export async function signOut() {
  signingOut = true;
  try {
    if (sessionStorage.getItem(KEY)) {
      const response = await authFetch("/auth/logout", { method: "POST" });
      if (!response.ok && response.status !== 401) throw new Error("Sign out could not be confirmed.");
    }
    sessionStorage.removeItem(KEY);
  } finally {
    signingOut = false;
  }
}

// Renew only while the user is actually interacting.
let lastActivity = Date.now();

for (const event of ["keydown", "pointerdown", "input", "scroll"]) {
  window.addEventListener(event, () => {
    lastActivity = Date.now();
  }, { passive: true });
}

setInterval(async () => {
  if (!sessionStorage.getItem(KEY)) return;
  if (document.visibilityState !== "visible") return;
  if (Date.now() - lastActivity > 120_000) return;

  try {
    await authFetch("/auth/heartbeat", { method: "POST" });
  } catch {
    // Network failures do not automatically erase an active session.
  }
}, 60_000);
