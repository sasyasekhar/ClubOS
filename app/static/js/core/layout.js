const returnFocus = new WeakMap();

const root = document.documentElement;
const header = document.querySelector("[data-persistent-header]");
const bottomNav = document.querySelector("[data-persistent-nav]");

function updateScrollInsets() {
  root.style.setProperty("--persistent-header-height", `${header?.offsetHeight ?? 0}px`);
  root.style.setProperty("--persistent-nav-height", `${bottomNav?.offsetHeight ?? 0}px`);
}

const layoutObserver = new ResizeObserver(updateScrollInsets);
if (header) layoutObserver.observe(header);
if (bottomNav) layoutObserver.observe(bottomNav);
updateScrollInsets();

// A control can be inside the viewport and still sit behind a persistent bar.
function revealContentFocus(target) {
  const visibleTop = (header?.offsetHeight ?? 0) + 4;
  let visibleBottom = root.clientHeight - (bottomNav?.offsetHeight ?? 0) - 4;
  const actions = target.closest(".editor")?.querySelector(".actions");
  if (actions && !actions.contains(target)) {
    const actionsTop = actions.getBoundingClientRect().top;
    if (actionsTop > visibleTop) visibleBottom = Math.min(visibleBottom, actionsTop - 4);
  }

  const control = target.getBoundingClientRect();
  const field = target.closest(".field")?.getBoundingClientRect() ?? control;
  let top = field.top;
  let bottom = field.bottom;
  for (const id of (target.getAttribute("aria-describedby") ?? "").split(/\s+/)) {
    const description = document.getElementById(id);
    if (!description?.textContent.trim() || !description.getClientRects().length) continue;
    const bounds = description.getBoundingClientRect();
    top = Math.min(top, bounds.top);
    bottom = Math.max(bottom, bounds.bottom);
  }
  // On short screens, keep the field itself visible if its full description cannot fit.
  if (bottom - top > visibleBottom - visibleTop) {
    top = control.top;
    bottom = control.bottom;
  }
  if (top < visibleTop || bottom - top > visibleBottom - visibleTop) {
    window.scrollBy({ top: top - visibleTop });
  } else if (bottom > visibleBottom) {
    window.scrollBy({ top: bottom - visibleBottom });
  }
}

let pointerDown = false;
document.addEventListener("pointerdown", () => { pointerDown = true; }, true);
for (const event of ["pointerup", "pointercancel"]) {
  document.addEventListener(event, () => { pointerDown = false; }, true);
}
document.addEventListener("focusin", ({ target }) => {
  // Finish the browser's focus scroll first, and keep controls in place during a click.
  if (pointerDown || !target.closest("main") || target.closest("dialog")) return;
  requestAnimationFrame(() => {
    if (document.activeElement === target && !pointerDown) revealContentFocus(target);
  });
});

export function openDialog(dialog, trigger = document.activeElement) {
  returnFocus.set(dialog, trigger);
  dialog.showModal();
}

function restoreFocus(dialog, target = returnFocus.get(dialog)) {
  returnFocus.delete(dialog);
  if (target?.isConnected && target.getClientRects().length) target.focus();
}

export function closeDialog(dialog, focusTarget = returnFocus.get(dialog)) {
  dialog.close();
  restoreFocus(dialog, focusTarget);
}

document.querySelectorAll("dialog").forEach((dialog) => {
  dialog.addEventListener("close", () => {
    if (!dialog.open) restoreFocus(dialog);
  });
});

document.addEventListener("click", (event) => {
  const trigger = event.target.closest("[data-open-dialog]");
  if (trigger) openDialog(document.getElementById(trigger.dataset.openDialog), trigger);
  const closer = event.target.closest("[data-close-dialog]");
  if (closer) closeDialog(closer.closest("dialog"));
  const link = event.target.closest(".nav-drawer a");
  if (link) {
    const dialog = link.closest("dialog");
    const id = link.getAttribute("href");
    const heading = id.startsWith("#") && document.getElementById(id.slice(1));
    if (heading) {
      event.preventDefault();
      heading.tabIndex = -1;
      history.pushState(null, "", id);
      closeDialog(dialog, heading);
      heading.scrollIntoView();
    } else {
      closeDialog(dialog);
    }
  }
  for (const disclosure of document.querySelectorAll(".disclosure[open]")) {
    if (!disclosure.contains(event.target)) disclosure.open = false;
  }
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  const disclosure = event.target.closest(".disclosure[open]");
  if (disclosure) {
    disclosure.open = false;
    disclosure.querySelector("summary").focus();
  }
});

const desktop = matchMedia("(min-width: 64rem)");
desktop.addEventListener("change", ({ matches }) => {
  const drawer = document.getElementById("nav-drawer");
  if (matches && drawer?.open) {
    closeDialog(drawer, document.querySelector(".side-rail a"));
  }
});
