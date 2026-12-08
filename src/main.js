/* =========================================================
   FILE: src/main.js
   NIMBUZU — application logic

   Storage schema (localStorage, key = CONFIG.storageKey):
   {
     theme: "dark" | "light",
     focusMode: boolean,
     searchEngine: "google" | "duckduckgo" | "bing",
     background: { type: "preset" | "custom", value: string },
     tasks: [{ id, text, done }],
     note: string,
     customLinks: [{ id, name, url }]
   }

   State lives in memory (Store.state) and is written back on
   change. Other open tabs are kept in sync via the "storage"
   event. The inline script in index.html's <head> reads theme,
   background and focus mode before first paint — keep it in
   step with Store.load() when the schema changes.

   Default quick links: edit src/sites.js.
========================================================= */

"use strict";

/* ---------------------------------------------------------
   Configuration
--------------------------------------------------------- */

const CONFIG = Object.freeze({
  storageKey: "nimbuzu",
  defaultView: "home",
  views: ["home", "tasks", "notes", "links", "settings"],

  searchEngines: {
    google: { label: "Google Search", endpoint: "https://www.google.com/search" },
    duckduckgo: { label: "DuckDuckGo", endpoint: "https://duckduckgo.com/" },
    bing: { label: "Bing", endpoint: "https://www.bing.com/search" },
  },

  // Gradients/images for these live in style.css (--scene-*).
  backgroundPresets: ["default", "aurora", "sunset", "mono"],

  themeColors: { dark: "#0b0d12", light: "#eef0f3" },

  quickLinksOnHome: 8,
  tasksOnHome: 4,
  statusResetMs: 2200,
  noteSaveDelayMs: 300,

  parallax: { range: 24, ease: 0.08, resetDelay: 250 },
});

const DEFAULT_STATUS = "SYSTEM READY";

const FALLBACK_FAVICON =
  "data:image/svg+xml;charset=UTF-8," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
      '<rect width="64" height="64" rx="16" fill="#171a21"/>' +
      '<path d="M18 17h28v8H27v7h15v8H27v7h19v8H18V17z" fill="#fff"/>' +
      "</svg>",
  );

/* ---------------------------------------------------------
   DOM
--------------------------------------------------------- */

const $ = (id) => document.getElementById(id);
let DOM = {};

function cacheDom() {
  DOM = {
    root: document.documentElement,
    themeMeta: document.querySelector('meta[name="theme-color"]'),
    background: $("background"),
    dashboard: $("dashboard"),
    views: document.querySelectorAll(".view"),
    navItems: document.querySelectorAll(".nav-item, .icon-button[data-view]"),

    topbarTime: $("topbar-time"),
    topbarDate: $("topbar-date"),
    heroTime: $("hero-time"),
    heroDate: $("hero-date"),
    greeting: $("greeting"),
    calendarDay: $("calendar-day"),
    calendarMonth: $("calendar-month"),
    calendarYear: $("calendar-year"),
    weekDays: document.querySelectorAll("#week-display [data-dow]"),

    searchForm: $("search-form"),
    searchInput: $("search-input"),
    searchEngineLabel: $("search-engine-label"),

    quickLinks: $("quick-links"),
    sitesGrid: $("sites-grid"),
    linkFilterInput: $("link-filter-input"),
    linkAddForm: $("link-add-form"),
    linkAddName: $("link-add-name"),
    linkAddUrl: $("link-add-url"),

    taskPreview: $("task-preview"),
    taskListFull: $("task-list-full"),
    taskAddForm: $("task-add-form"),
    taskAddInput: $("task-add-input"),
    taskFilters: $("task-filters"),
    taskCountLabel: $("task-count-label"),
    clearCompleted: $("clear-completed"),
    addTaskShortcut: $("add-task-shortcut"),

    quickNote: $("quick-note"),
    notesFull: $("notes-full"),
    notesStatus: $("notes-status"),
    notesClear: $("notes-clear"),

    themeSwitch: $("theme-switch"),
    engineSwitch: $("engine-switch"),
    bgOptions: $("bg-options"),
    bgCustomForm: $("bg-custom-form"),
    bgCustomUrl: $("bg-custom-url"),
    focusToggle: $("focus-toggle"),
    resetDataBtn: $("reset-data-btn"),

    status: $("status"),
  };
}

/** Marks the button whose data-value matches as active/pressed. */
function setPressed(group, value) {
  group?.querySelectorAll("[data-value]").forEach((btn) => {
    const on = btn.dataset.value === value;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", String(on));
  });
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

/* ---------------------------------------------------------
   Utilities
--------------------------------------------------------- */

const Utils = {
  uid() {
    return globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2, 12);
  },

  /** Accepts "example.com" or a full http(s) URL; returns a URL or null. */
  parseWebUrl(input) {
    const value = String(input || "").trim();
    if (!value) return null;
    const withScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(value)
      ? value
      : `https://${value}`;
    try {
      const url = new URL(withScheme);
      const ok = (url.protocol === "https:" || url.protocol === "http:") && url.hostname;
      return ok ? url : null;
    } catch {
      return null;
    }
  },

  /** Like parseWebUrl, but also allows data:image/… URLs. */
  parseImageUrl(input) {
    const value = String(input || "").trim();
    if (/^data:image\//i.test(value)) return value;
    return Utils.parseWebUrl(value)?.href ?? null;
  },

  greetingFor(hour) {
    if (hour < 6) return "Good night";
    if (hour < 12) return "Good morning";
    if (hour < 18) return "Good afternoon";
    return "Good evening";
  },

  isEditable(target) {
    if (!(target instanceof Element)) return false;
    if (target.isContentEditable) return true;
    return target.matches(
      "textarea, select, input:not([type=checkbox], [type=radio], [type=button], [type=submit], [type=reset])",
    );
  },

  plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
  },
};

/* ---------------------------------------------------------
   Store — single in-memory copy of the saved state
--------------------------------------------------------- */

const Store = {
  state: null,
  pendingWrite: null,
  disabled: false,

  load() {
    let raw = {};
    try {
      raw = JSON.parse(localStorage.getItem(CONFIG.storageKey)) || {};
    } catch {
      // Corrupt data or blocked storage (some browsers under file://).
    }
    const bg = raw.background || {};
    const isString = (v) => typeof v === "string";

    // Only known fields survive, which also drops legacy ones.
    this.state = {
      theme: raw.theme === "light" ? "light" : "dark",
      focusMode: raw.focusMode === true,
      searchEngine: CONFIG.searchEngines[raw.searchEngine] ? raw.searchEngine : "google",
      background:
        bg.type === "custom" && isString(bg.value)
          ? { type: "custom", value: bg.value }
          : {
              type: "preset",
              value: CONFIG.backgroundPresets.includes(bg.value) ? bg.value : "default",
            },
      tasks: (Array.isArray(raw.tasks) ? raw.tasks : [])
        .filter((t) => t && isString(t.text))
        .map((t) => ({ id: isString(t.id) ? t.id : Utils.uid(), text: t.text, done: t.done === true })),
      note: isString(raw.note) ? raw.note : "",
      customLinks: (Array.isArray(raw.customLinks) ? raw.customLinks : [])
        .filter((l) => l && isString(l.name) && isString(l.url))
        .map((l) => ({ id: isString(l.id) ? l.id : Utils.uid(), name: l.name, url: l.url })),
    };
    return this.state;
  },

  save() {
    window.clearTimeout(this.pendingWrite);
    this.pendingWrite = null;
    if (this.disabled) return true;
    try {
      localStorage.setItem(CONFIG.storageKey, JSON.stringify(this.state));
      return true;
    } catch {
      // Storage full or unavailable; state still works for this session.
      setStatus("Couldn't save — browser storage is full or blocked");
      return false;
    }
  },

  /** Debounced save for high-frequency edits (typing). */
  saveSoon(delay) {
    window.clearTimeout(this.pendingWrite);
    this.pendingWrite = window.setTimeout(() => this.save(), delay);
  },

  flush() {
    if (this.pendingWrite !== null) this.save();
  },

  clear() {
    this.disabled = true;
    window.clearTimeout(this.pendingWrite);
    try {
      localStorage.removeItem(CONFIG.storageKey);
    } catch {
      // Ignore storage errors.
    }
  },
};

/* ---------------------------------------------------------
   Status bar
--------------------------------------------------------- */

let statusTimer = null;

function setStatus(message) {
  DOM.status.textContent = message;
  window.clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => {
    DOM.status.textContent = DEFAULT_STATUS;
  }, CONFIG.statusResetMs);
}

/** Saves state; shows the success message only if the save worked
    (a failed save reports its own error, which must stay visible). */
function commit(message) {
  if (Store.save() && message) setStatus(message);
}

/* ---------------------------------------------------------
   View routing (hash based, so Back/Forward and reload work)
--------------------------------------------------------- */

let currentView = null;

function viewFromHash() {
  const name = location.hash.slice(1);
  return CONFIG.views.includes(name) ? name : CONFIG.defaultView;
}

function showView(name) {
  if (name === currentView) return;
  currentView = name;

  DOM.views.forEach((view) => {
    view.hidden = view.id !== `view-${name}`;
  });

  DOM.navItems.forEach((item) => {
    const on = item.dataset.view === name;
    item.classList.toggle("active", on);
    if (on) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });

  DOM.dashboard.scrollTop = 0;
  document.title =
    name === CONFIG.defaultView
      ? "NIMBUZU"
      : `${name[0].toUpperCase()}${name.slice(1)} · NIMBUZU`;

  if (name === "links") renderSitesGrid();
}

function navigate(name) {
  showView(name);
  const hash = name === CONFIG.defaultView ? "" : `#${name}`;
  if (location.hash !== hash) {
    // An empty hash would leave a bare "#" in the address bar.
    try {
      history.pushState(null, "", hash || location.pathname + location.search);
    } catch {
      location.hash = hash; // Some browsers restrict pushState on file://
    }
  }
}

function initRouting() {
  document.addEventListener("click", (event) => {
    const target = event.target.closest("[data-view]");
    if (!target) return;
    event.preventDefault();
    navigate(target.dataset.view);
  });

  window.addEventListener("popstate", () => showView(viewFromHash()));
  window.addEventListener("hashchange", () => showView(viewFromHash()));

  showView(viewFromHash());
}

/* ---------------------------------------------------------
   Clock + calendar
--------------------------------------------------------- */

function initClock() {
  const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
  const date = new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long" });
  const month = new Intl.DateTimeFormat(undefined, { month: "long" });
  let timer = null;

  const update = () => {
    const now = new Date();
    const timeText = time.format(now);
    const dateText = date.format(now);

    DOM.topbarTime.textContent = timeText;
    DOM.topbarDate.textContent = dateText;
    DOM.heroTime.textContent = timeText;
    DOM.heroDate.textContent = dateText;
    DOM.greeting.textContent = Utils.greetingFor(now.getHours());

    DOM.calendarDay.textContent = String(now.getDate());
    DOM.calendarMonth.textContent = month.format(now);
    DOM.calendarYear.textContent = String(now.getFullYear());

    const today = now.getDay();
    DOM.weekDays.forEach((day) => {
      const on = Number(day.dataset.dow) === today;
      day.classList.toggle("today", on);
      if (on) day.setAttribute("aria-current", "date");
      else day.removeAttribute("aria-current");
    });

    // Re-run at the start of the next minute.
    window.clearTimeout(timer);
    const delay = (60 - now.getSeconds()) * 1000 - now.getMilliseconds();
    timer = window.setTimeout(update, Math.max(delay, 250));
  };

  // Timers are throttled in background tabs; catch up when shown.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) update();
  });

  update();
}

/* ---------------------------------------------------------
   Search
--------------------------------------------------------- */

function applyEngine() {
  const key = Store.state.searchEngine;
  DOM.searchEngineLabel.textContent = CONFIG.searchEngines[key].label;
  setPressed(DOM.engineSwitch, key);
}

function focusSearch({ select = false } = {}) {
  navigate("home");
  DOM.searchInput.focus();
  if (select) DOM.searchInput.select();
}

function initSearch() {
  DOM.searchForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const query = DOM.searchInput.value.trim();
    if (!query) {
      DOM.searchInput.focus();
      return;
    }

    const url = new URL(CONFIG.searchEngines[Store.state.searchEngine].endpoint);
    url.searchParams.set("q", query);
    window.open(url.href, "_blank", "noopener,noreferrer");

    DOM.searchInput.value = "";
    setStatus("Search opened");
  });

  DOM.engineSwitch.addEventListener("click", (event) => {
    const key = event.target.closest("[data-value]")?.dataset.value;
    if (!CONFIG.searchEngines[key] || key === Store.state.searchEngine) return;
    Store.state.searchEngine = key;
    applyEngine();
    commit(`Search engine: ${CONFIG.searchEngines[key].label}`);
  });
}

/* ---------------------------------------------------------
   Keyboard shortcuts
--------------------------------------------------------- */

function initKeyboard() {
  document.addEventListener("keydown", (event) => {
    // Autofill can dispatch keydown events without a key.
    if (event.defaultPrevented || event.isComposing || typeof event.key !== "string") return;

    const key = event.key.toLowerCase();
    const modifier = event.ctrlKey || event.metaKey;

    if (modifier && !event.altKey && !event.shiftKey && key === "k") {
      event.preventDefault();
      focusSearch({ select: true });
      return;
    }

    // Leave other browser shortcuts (Ctrl+F, etc.) alone.
    if (modifier || event.altKey) return;

    if (key === "escape" && event.target === DOM.searchInput) {
      DOM.searchInput.value = "";
      DOM.searchInput.blur();
      return;
    }

    if (Utils.isEditable(event.target)) return;

    if (key === "/") {
      event.preventDefault();
      focusSearch();
    } else if (key === "f" && !event.repeat) {
      setFocusMode(!Store.state.focusMode);
    }
  });
}

/* ---------------------------------------------------------
   Links
--------------------------------------------------------- */

function getDefaultLinks() {
  // `sites` is a top-level const from src/sites.js (not a window property).
  // It is hand-edited, so skip malformed entries instead of crashing.
  if (typeof sites === "undefined" || !Array.isArray(sites)) return [];
  return sites.filter(
    (s) => s && typeof s.name === "string" && typeof s.url === "string",
  );
}

function buildLinkItem(site, removable) {
  const url = Utils.parseWebUrl(site.url);
  if (!url) return null;

  const item = el("li", "site-item");
  const card = el("a", "site");
  card.href = url.href;
  card.target = "_blank";
  card.rel = "noopener noreferrer";

  const icon = el("img", "site-icon");
  icon.width = 32;
  icon.height = 32;
  icon.alt = "";
  icon.loading = "lazy";
  icon.decoding = "async";
  icon.referrerPolicy = "no-referrer";
  icon.addEventListener(
    "error",
    () => {
      icon.src = FALLBACK_FAVICON;
    },
    { once: true },
  );
  icon.src = site.favicon || `https://www.google.com/s2/favicons?sz=64&domain=${url.hostname}`;

  const content = el("span", "site-content");
  content.append(
    el("span", "site-name", site.name),
    el("span", "site-domain", url.hostname.replace(/^www\./, "")),
  );
  card.append(icon, content);
  item.append(card);

  if (removable) {
    const remove = el("button", "site-remove", "×");
    remove.type = "button";
    remove.dataset.removeLink = site.id;
    remove.setAttribute("aria-label", `Remove ${site.name}`);
    item.append(remove);
  }

  return item;
}

function renderLinkList(container, entries, emptyText) {
  const fragment = document.createDocumentFragment();
  for (const [site, removable] of entries) {
    const item = buildLinkItem(site, removable);
    if (item) fragment.append(item);
  }
  if (!fragment.childNodes.length) fragment.append(el("li", "empty-hint", emptyText));
  container.replaceChildren(fragment);
}

function renderQuickLinks() {
  const entries = [...Store.state.customLinks, ...getDefaultLinks()]
    .slice(0, CONFIG.quickLinksOnHome)
    .map((site) => [site, false]);
  renderLinkList(DOM.quickLinks, entries, "No links yet.");
}

function renderSitesGrid() {
  const query = DOM.linkFilterInput.value.trim().toLowerCase();
  const matches = (site) =>
    !query ||
    site.name.toLowerCase().includes(query) ||
    site.url.toLowerCase().includes(query);

  const entries = [
    ...Store.state.customLinks.filter(matches).map((s) => [s, true]),
    ...getDefaultLinks().filter(matches).map((s) => [s, false]),
  ];
  renderLinkList(
    DOM.sitesGrid,
    entries,
    query ? "No links match your filter." : "No links yet — add one above.",
  );
}

function renderLinks() {
  renderQuickLinks();
  if (currentView === "links") renderSitesGrid();
}

function initLinks() {
  renderLinks();

  DOM.linkFilterInput.addEventListener("input", renderSitesGrid);

  DOM.sitesGrid.addEventListener("click", (event) => {
    const id = event.target.closest("[data-remove-link]")?.dataset.removeLink;
    if (!id) return;
    Store.state.customLinks = Store.state.customLinks.filter((l) => l.id !== id);
    renderLinks();
    commit("Link removed");
  });

  DOM.linkAddForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = Utils.parseWebUrl(DOM.linkAddUrl.value);
    const name =
      DOM.linkAddName.value.trim() || url?.hostname.replace(/^www\./, "");

    if (!url) {
      setStatus("Enter a valid URL");
      DOM.linkAddUrl.focus();
      return;
    }

    Store.state.customLinks.unshift({ id: Utils.uid(), name, url: url.href });

    DOM.linkAddForm.reset();
    DOM.linkFilterInput.value = "";
    DOM.linkAddName.focus();
    renderLinks();
    commit("Link added");
  });
}

/* ---------------------------------------------------------
   Tasks
--------------------------------------------------------- */

let taskFilter = "all";

const TASK_FILTERS = {
  all: () => true,
  active: (task) => !task.done,
  completed: (task) => task.done,
};

function buildTaskItem(task, removable) {
  const item = el("li", task.done ? "task-item completed" : "task-item");
  item.dataset.id = task.id;

  const label = el("label", "task-label");
  const input = el("input");
  input.type = "checkbox";
  input.checked = task.done;
  label.append(input, el("span", "task-check"), el("span", "task-text", task.text));
  item.append(label);

  if (removable) {
    const remove = el("button", "task-remove", "×");
    remove.type = "button";
    remove.setAttribute("aria-label", `Remove task: ${task.text}`);
    item.append(remove);
  }
  return item;
}

function renderTaskList(container, tasks, removable, emptyText) {
  const fragment = document.createDocumentFragment();
  tasks.forEach((task) => fragment.append(buildTaskItem(task, removable)));
  if (!tasks.length) fragment.append(el("li", "empty-hint", emptyText));
  container.replaceChildren(fragment);
}

function renderTasks() {
  const { tasks } = Store.state;

  renderTaskList(
    DOM.taskPreview,
    tasks.slice(0, CONFIG.tasksOnHome),
    false,
    "No tasks yet — add one below.",
  );
  renderTaskList(
    DOM.taskListFull,
    tasks.filter(TASK_FILTERS[taskFilter]),
    true,
    tasks.length ? "Nothing here." : "No tasks yet.",
  );

  const open = tasks.filter((t) => !t.done).length;
  DOM.taskCountLabel.textContent = `${Utils.plural(open, "task")} left`;
  DOM.clearCompleted.disabled = open === tasks.length;
}

function updateTasks(tasks, message) {
  Store.state.tasks = tasks;
  renderTasks();
  commit(message);
}

/** Re-renders, then puts keyboard focus back on the same row's control. */
function refocusTask(container, id, selector) {
  const row = container.querySelector(`[data-id="${CSS.escape(id)}"]`);
  row?.querySelector(selector)?.focus();
}

function handleTaskEvents(container) {
  container.addEventListener("change", (event) => {
    const id = event.target.closest(".task-item")?.dataset.id;
    if (!id) return;
    const hadFocus = document.activeElement === event.target;
    updateTasks(
      Store.state.tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t)),
    );
    if (hadFocus) refocusTask(container, id, "input");
  });

  container.addEventListener("click", (event) => {
    const remove = event.target.closest(".task-remove");
    if (!remove) return;
    const id = remove.closest(".task-item").dataset.id;
    updateTasks(Store.state.tasks.filter((t) => t.id !== id), "Task removed");
    DOM.taskAddInput.focus();
  });
}

function initTasks() {
  renderTasks();
  handleTaskEvents(DOM.taskPreview);
  handleTaskEvents(DOM.taskListFull);

  DOM.taskAddForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = DOM.taskAddInput.value.trim();
    if (!text) return;
    DOM.taskAddInput.value = "";
    updateTasks(
      [{ id: Utils.uid(), text, done: false }, ...Store.state.tasks],
      "Task added",
    );
  });

  DOM.addTaskShortcut.addEventListener("click", () => {
    navigate("tasks");
    DOM.taskAddInput.focus();
  });

  DOM.taskFilters.addEventListener("click", (event) => {
    const filter = event.target.closest("[data-filter]")?.dataset.filter;
    if (!TASK_FILTERS[filter]) return;
    taskFilter = filter;
    DOM.taskFilters.querySelectorAll("[data-filter]").forEach((btn) => {
      const on = btn.dataset.filter === filter;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-pressed", String(on));
    });
    renderTasks();
  });

  DOM.clearCompleted.addEventListener("click", () => {
    updateTasks(Store.state.tasks.filter((t) => !t.done), "Completed tasks cleared");
  });
}

/* ---------------------------------------------------------
   Notes (Home quick note and Notes view share one value)
--------------------------------------------------------- */

let noteStatusTimer = null;

function renderNote() {
  for (const field of [DOM.quickNote, DOM.notesFull]) {
    if (field.value !== Store.state.note && document.activeElement !== field) {
      field.value = Store.state.note;
    }
  }
}

function setNote(value, source) {
  Store.state.note = value;
  Store.saveSoon(CONFIG.noteSaveDelayMs);

  const other = source === DOM.quickNote ? DOM.notesFull : DOM.quickNote;
  other.value = value;

  DOM.notesStatus.textContent = "Saved";
  window.clearTimeout(noteStatusTimer);
  noteStatusTimer = window.setTimeout(() => {
    DOM.notesStatus.textContent = "Saved automatically";
  }, 1200);
}

function initNotes() {
  renderNote();

  for (const field of [DOM.quickNote, DOM.notesFull]) {
    field.addEventListener("input", () => setNote(field.value, field));
  }

  DOM.notesClear.addEventListener("click", () => {
    if (!Store.state.note) return;
    if (!window.confirm("Clear the note? This can't be undone.")) return;
    DOM.quickNote.value = "";
    setNote("", DOM.quickNote);
    Store.flush();
    setStatus("Note cleared");
  });
}

/* ---------------------------------------------------------
   Theme
--------------------------------------------------------- */

function applyTheme() {
  const { theme } = Store.state;
  DOM.root.dataset.theme = theme;
  DOM.themeMeta?.setAttribute("content", CONFIG.themeColors[theme]);
  setPressed(DOM.themeSwitch, theme);
}

function initTheme() {
  applyTheme();

  DOM.themeSwitch.addEventListener("click", (event) => {
    const value = event.target.closest("[data-value]")?.dataset.value;
    if (!CONFIG.themeColors[value] || value === Store.state.theme) return;
    Store.state.theme = value;
    applyTheme();
    commit(value === "light" ? "Light theme" : "Dark theme");
  });
}

/* ---------------------------------------------------------
   Background
--------------------------------------------------------- */

function applyBackground() {
  const { type, value } = Store.state.background;
  const custom = type === "custom";

  // Presets are CSS-driven via [data-bg]; custom images override
  // --bg-image on the root. The URL is absolute, so it resolves the
  // same regardless of which stylesheet consumes the property.
  DOM.root.dataset.bg = custom ? "custom" : value;
  if (custom) DOM.root.style.setProperty("--bg-image", `url(${JSON.stringify(value)})`);
  else DOM.root.style.removeProperty("--bg-image");

  setPressed(DOM.bgOptions, custom ? null : value);
}

let bgProbe = null;

function setBackground(background) {
  Store.state.background = background;
  applyBackground();
  commit("Background updated");
}

function initBackground() {
  applyBackground();

  DOM.bgOptions.addEventListener("click", (event) => {
    const value = event.target.closest("[data-value]")?.dataset.value;
    if (!CONFIG.backgroundPresets.includes(value)) return;
    setBackground({ type: "preset", value });
  });

  DOM.bgCustomForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const url = Utils.parseImageUrl(DOM.bgCustomUrl.value);
    if (!url) {
      setStatus("Enter a valid image URL");
      return;
    }

    // Make sure the image actually loads before switching to it.
    // Only the most recent submission may apply.
    setStatus("Loading image…");
    const probe = new Image();
    bgProbe = probe;
    probe.onload = () => {
      if (bgProbe !== probe) return;
      bgProbe = null;
      DOM.bgCustomUrl.value = "";
      setBackground({ type: "custom", value: url });
    };
    probe.onerror = () => {
      if (bgProbe !== probe) return;
      bgProbe = null;
      setStatus("Couldn't load that image");
    };
    probe.src = url;
  });
}

/* ---------------------------------------------------------
   Focus mode
--------------------------------------------------------- */

function applyFocusMode() {
  const on = Store.state.focusMode;
  DOM.root.classList.toggle("focus-mode", on);
  DOM.focusToggle.textContent = on ? "On" : "Off";
  DOM.focusToggle.setAttribute("aria-pressed", String(on));
}

function setFocusMode(on) {
  Store.state.focusMode = on;
  applyFocusMode();
  commit(on ? "Focus mode on" : "Focus mode off");
}

function initFocusMode() {
  applyFocusMode();
  DOM.focusToggle.addEventListener("click", () => setFocusMode(!Store.state.focusMode));
}

/* ---------------------------------------------------------
   Reset
--------------------------------------------------------- */

function initReset() {
  DOM.resetDataBtn.addEventListener("click", () => {
    const confirmed = window.confirm(
      "This clears tasks, notes, custom links and preferences on this device. Continue?",
    );
    if (!confirmed) return;
    Store.clear();
    location.replace(location.pathname + location.search);
  });
}

/* ---------------------------------------------------------
   Persistence lifecycle + cross-tab sync
--------------------------------------------------------- */

function renderAll() {
  applyTheme();
  applyBackground();
  applyFocusMode();
  applyEngine();
  renderLinks();
  renderTasks();
  renderNote();
}

function initSync() {
  // Write any pending (debounced) note edit before the page goes away.
  window.addEventListener("pagehide", () => Store.flush());
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) Store.flush();
  });

  // Another NIMBUZU tab changed the data: adopt it.
  window.addEventListener("storage", (event) => {
    if (event.key !== CONFIG.storageKey && event.key !== null) return;
    const unsavedNote = Store.pendingWrite !== null ? Store.state.note : null;
    Store.load();
    if (unsavedNote !== null) Store.state.note = unsavedNote;
    renderAll();
  });
}

/* ---------------------------------------------------------
   Parallax
--------------------------------------------------------- */

function initParallax() {
  const noMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const coarse = matchMedia("(pointer: coarse)").matches;
  if (noMotion || coarse) return;

  const { range, ease, resetDelay } = CONFIG.parallax;
  let targetX = 0;
  let targetY = 0;
  let x = 0;
  let y = 0;
  let frame = null;
  let resetTimer = null;

  const animate = () => {
    x += (targetX - x) * ease;
    y += (targetY - y) * ease;
    DOM.background.style.transform = `translate3d(${x * range}px, ${y * range}px, 0)`;

    const settled = Math.abs(targetX - x) + Math.abs(targetY - y) < 0.001;
    frame = settled ? null : requestAnimationFrame(animate);
  };

  const start = () => {
    frame ??= requestAnimationFrame(animate);
  };

  document.addEventListener(
    "mousemove",
    (event) => {
      targetX = event.clientX / innerWidth - 0.5;
      targetY = event.clientY / innerHeight - 0.5;
      start();

      window.clearTimeout(resetTimer);
      resetTimer = window.setTimeout(() => {
        targetX = 0;
        targetY = 0;
        start();
      }, resetDelay);
    },
    { passive: true },
  );
}

/* ---------------------------------------------------------
   App
--------------------------------------------------------- */

function init() {
  cacheDom();
  Store.load();

  // Each feature starts independently: one failing must not take
  // the rest of the dashboard down with it.
  const features = [
    initTheme,
    initBackground,
    initFocusMode,
    initRouting,
    initClock,
    initSearch,
    applyEngine,
    initKeyboard,
    initLinks,
    initTasks,
    initNotes,
    initReset,
    initSync,
    initParallax,
  ];
  for (const start of features) {
    try {
      start();
    } catch (error) {
      console.error(`NIMBUZU: ${start.name} failed`, error);
    }
  }
}

// Scripts are deferred, so the DOM is ready.
init();
