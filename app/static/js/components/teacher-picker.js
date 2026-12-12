import { button, element, field, request } from "../core/workspace-ui.js";

export function teacherPicker(parent) {
  const input = field(parent, "", "Teacher", "text", {optional:true, max:100});
  input.removeAttribute("name");
  input.autocomplete = "off";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  const wrapper = input.closest(".field");
  const popup = element("div", null, "teacher-options");
  popup.hidden = true;
  const list = element("div", null, "teacher-option-list");
  list.id = input.id + "-options";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Teachers");
  input.setAttribute("aria-controls", list.id);
  const status = element("p", null, "feedback");
  status.setAttribute("role", "status");
  const error = element("p", null, "feedback");
  error.id = input.id + "-error";
  error.setAttribute("role", "status");
  error.dataset.tone = "danger";
  input.setAttribute("aria-describedby", error.id);
  const more = button("More teachers", () => void load(cursor));
  const retry = button("Retry", () => void load(failedCursor));
  for (const control of [more, retry]) {
    control.addEventListener("mousedown", event => event.preventDefault());
  }
  popup.append(list, status, more, retry);
  wrapper.append(popup, error);

  let selected, rows = [], cursor, failedCursor, timer, active = -1, version = 0, loading;

  function highlight(index) {
    list.children[active]?.setAttribute("aria-selected", "false");
    active = index;
    const item = list.children[active];
    if (item) {
      item.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", item.id);
      item.scrollIntoView({block:"nearest"});
    } else input.removeAttribute("aria-activedescendant");
  }

  function clearError() {
    error.textContent = "";
    input.removeAttribute("aria-invalid");
  }

  function close() {
    ++version;
    clearTimeout(timer);
    loading = false;
    popup.hidden = true;
    input.setAttribute("aria-expanded", "false");
    highlight(-1);
  }

  function choose(row) {
    selected = row;
    input.value = row.full_name;
    clearError();
    input.focus();
    close();
  }

  async function load(after) {
    if (loading || popup.hidden) return;
    const ticket = version;
    loading = true;
    status.textContent = "Loading teachers…";
    more.setAttribute("aria-disabled", "true");
    retry.setAttribute("aria-disabled", "true");
    try {
      const params = new URLSearchParams({q:selected ? "" : input.value.trim()});
      if (after) params.set("after", after);
      const page = await request("/workspace/teacher-options?" + params);
      if (ticket !== version) return;
      const first = rows.length;
      for (const row of page.items) {
        const option = element("div", row.full_name, "teacher-option");
        option.id = list.id + "-" + rows.length;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.addEventListener("mousedown", event => event.preventDefault());
        option.addEventListener("click", () => choose(row));
        rows.push(row);
        list.append(option);
      }
      cursor = page.next_cursor;
      if (popup.contains(document.activeElement)) input.focus();
      more.hidden = !cursor;
      retry.hidden = true;
      status.textContent = rows.length ? "" : "No teachers found.";
      if (after && rows.length > first) highlight(first);
    } catch {
      if (ticket !== version) return;
      failedCursor = after;
      status.textContent = "Teachers could not be loaded.";
      retry.hidden = false;
    } finally {
      if (ticket === version) {
        loading = false;
        more.removeAttribute("aria-disabled");
        retry.removeAttribute("aria-disabled");
      }
    }
  }

  function start(delay = 0) {
    close();
    rows = [];
    cursor = null;
    list.replaceChildren();
    for (const control of [more, retry]) control.hidden = true;
    status.textContent = "Loading teachers…";
    popup.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (delay) timer = setTimeout(() => void load(), delay);
    else void load();
  }

  const open = () => { if (popup.hidden && !input.disabled) start(); };
  input.addEventListener("focus", open);
  input.addEventListener("click", open);
  input.addEventListener("input", () => {
    selected = null;
    clearError();
    start(180);
  });
  wrapper.addEventListener("focusout", event => {
    if (!wrapper.contains(event.relatedTarget)) close();
  });
  wrapper.addEventListener("keydown", event => {
    if (event.key === "Escape" && !popup.hidden) {
      event.preventDefault();
      event.stopPropagation();
      input.focus();
      close();
    }
  });
  input.addEventListener("keydown", event => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      open();
      if (!rows.length) return;
      const direction = event.key === "ArrowDown" ? 1 : -1;
      if (direction === 1 && active === rows.length - 1 && cursor) void load(cursor);
      else highlight(active < 0 && direction < 0 ? rows.length - 1 : Math.max(0, Math.min(rows.length - 1, active + direction)));
    } else if (event.key === "Enter" && !popup.hidden) {
      event.preventDefault();
      if (active >= 0) choose(rows[active]);
    }
  });

  return {
    input,
    setEnabled(enabled) {
      wrapper.hidden = input.disabled = !enabled;
      input.setAttribute("aria-required", String(enabled));
      if (!enabled) {
        close();
        clearError();
        selected = null;
        input.value = "";
      }
    },
    requireSelection() {
      if (selected) return selected;
      error.textContent = "Please choose a teacher from your school.";
      input.setAttribute("aria-invalid", "true");
      input.focus();
      return null;
    },
  };
}
