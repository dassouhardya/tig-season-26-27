const periods = [
  { number: 1, start: 2, end: 5 },
  { number: 2, start: 6, end: 10 },
  { number: 3, start: 11, end: 30 },
  { number: 4, start: 31, end: 38 }
];
const $ = id => document.getElementById(id);
const dcLabel = /^DC\s*\d*\s*(?:\(|$)/i;
const h2hLabel = /^H2H\b/i;
const scoreFields = new Map([
  ["player", "Player"], ["assignment", "Assignment"], ["raw", "Raw"],
  ["multiplier", "Multiplier"], ["final", "Final"]
]);
const headerAliases = { column1: "player", assignement: "assignment", multipler: "multiplier" };
const raceLabel = /^Races?\s*:?$/i;
const key = name => name.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
let tabs = [];
let activePeriod;
let activeWeek;
let revision = 0;
let refreshing = false;
let live = true;
let readAt;

export function parseCsv(csv) {
  const records = [];
  let row = [];
  let field = "";
  let quoted = false;
  csv = csv.replace(/^\uFEFF/, "");
  for (let index = 0; index < csv.length; index++) {
    const char = csv[index];
    if (quoted) {
      if (char === '"' && csv[index + 1] === '"') {
        field += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"' && field === "") {
      quoted = true;
    } else if (char === ",") {
      row.push(field.trim());
      field = "";
    } else if (char === "\n" || char === "\r") {
      records.push([...row, field.trim()]);
      row = [];
      field = "";
      if (char === "\r" && csv[index + 1] === "\n") index++;
    } else {
      field += char;
    }
  }
  if (quoted) throw new Error("Google returned an incomplete CSV.");
  if (field || row.length) records.push([...row, field.trim()]);
  return records;
}

const cachePrefix = "tig-season-26-27:";
const cacheLifetime = 24 * 60 * 60 * 1000;
const freshFor = 60_000;
const sheets = new Map();
const pendingSheets = new Map();
let warming = false;
const sheetKey = tab => cachePrefix + (tab?.gid ?? "tabs");

function readCachedSheet(tab, maxAge = cacheLifetime) {
  const id = sheetKey(tab);
  try {
    const entry = sheets.get(id) ?? JSON.parse(localStorage.getItem(id));
    if (entry && Date.now() - entry.savedAt < maxAge && Array.isArray(entry.data)) {
      sheets.set(id, entry);
      return entry.data;
    }
  } catch {}
  return null;
}

async function downloadSheet(tab) {
  const response = await fetch(tab ? `/api/sheets?gid=${encodeURIComponent(tab.gid)}` : "/api/sheets");
  if (!response.ok) throw new Error("Couldn’t load data from Google Sheets.");
  const data = tab ? parseCsv(await response.text()) : await response.json();
  const entry = { savedAt: Date.now(), data };
  const id = sheetKey(tab);
  sheets.set(id, entry);
  try {
    localStorage.setItem(id, JSON.stringify(entry));
  } catch {}
  return data;
}

function fetchSheet(tab) {
  const id = sheetKey(tab);
  if (!pendingSheets.has(id)) {
    pendingSheets.set(id, downloadSheet(tab).finally(() => pendingSheets.delete(id)));
  }
  return pendingSheets.get(id);
}

async function warmSelections() {
  if (warming) return;
  warming = true;
  try {
    const selectedPeriod = activePeriod;
    const otherPeriods = publishedPeriods()
      .filter(period => period !== selectedPeriod)
      .sort((a, b) => Math.abs(a.number - selectedPeriod.number) - Math.abs(b.number - selectedPeriod.number));
    const weeks = availableWeeks(selectedPeriod);
    const index = weeks.findIndex(week => week.gid === activeWeek?.gid);
    const targets = [
      ...otherPeriods.flatMap(period => [availableWeeks(period).at(-1), rosterTab(period)]),
      weeks[index - 1], weeks[index + 1]
    ].filter(tab => tab && !readCachedSheet(tab));
    // Start after the visible scorecard loads. Limit background requests to pairs.
    for (let start = 0; start < targets.length; start += 2) {
      await Promise.allSettled(targets.slice(start, start + 2).map(tab =>
        readCachedSheet(tab) ? null : fetchSheet(tab)));
    }
  } finally {
    warming = false;
  }
}

function lineupRoles(rows, playerColumn, total) {
  if (playerColumn < 0) return new Map();
  const formationPattern = /^([0-5])\s*[-–—]\s*([0-5])\s*[-–—]\s*([0-3])$/;
  const formations = rows.map(row =>
    row[playerColumn]?.replace(/^\((.*)\)$/, "$1").trim().match(formationPattern));
  const formationIndex = formations.findIndex(formation =>
    formation && formation.slice(1).reduce((sum, count) => sum + Number(count), 0) === 10);
  const roles = new Map();
  if (formationIndex < 0) return roles;

  const counts = formations[formationIndex].slice(1).map(Number);
  const outfield = ["Defender", "Midfielder", "Forward"].flatMap((role, index) =>
    Array(counts[index]).fill(role));
  const benchLabel = /^(?:sub(?:s|stitutes?)?|bench)\s*:?$/i;
  let starters = 0;
  let bench = false;
  const lastNamedRow = rows.findLastIndex(row => Boolean(row[playerColumn]));
  for (let index = formationIndex + 1; index < rows.length; index++) {
    const row = rows[index];
    const name = row[playerColumn];
    if ((row === total && index >= lastNamedRow) || /^total\b/i.test(name ?? "")) break;
    if (benchLabel.test(name ?? "")) {
      bench = true;
      continue;
    }
    // A blank slot within an unfinished XI does not shift subsequent positions.
    if (!name && (bench || starters === 0 || starters > outfield.length)) continue;
    if (starters === 0 && !bench) {
      starters++;
      continue;
    }
    const role = bench || starters > outfield.length ? "Substitute" : outfield[starters++ - 1];
    if (name) roles.set(row, role);
  }
  return roles;
}

export function scoresFrom(rows) {
  const shown = rows.map(row => row.slice(3));
  const header = shown.findIndex(row => row.some(cell => key(cell) === "final"));
  const width = Math.max(0, ...shown.map(row => row.length));
  const marker = cell => dcLabel.test(cell) || h2hLabel.test(cell) || raceLabel.test(cell);
  let boundary = width;
  const finalColumn = header < 0 ? -1 : shown[header].findIndex(cell => key(cell) === "final");
  const auxiliaryColumns = shown.flatMap((row, index) => index === header ? [] :
    row.flatMap((cell, col) => col > finalColumn && marker(cell) ? [col] : []));
  if (auxiliaryColumns.length) boundary = Math.min(...auxiliaryColumns);
  const left = shown.map(row => row.slice(0, boundary));
  const sourceHeaders = (left[header] ?? []).map(cell => headerAliases[key(cell)] ?? key(cell));
  const selectedFields = [...scoreFields].filter(([field]) => sourceHeaders.includes(field));
  const columns = selectedFields.map(([field]) => sourceHeaders.indexOf(field));
  const headers = selectedFields.map(([, title]) => title);
  const challenges = [];
  const matchups = [];
  const extras = [];
  let group;
  for (const row of shown) {
    const side = row.slice(boundary);
    const first = side.findIndex(Boolean);
    if (first < 0) continue;
    const cells = side.slice(first, side.findLastIndex(Boolean) + 1);
    const [title, ...values] = cells;
    if (dcLabel.test(title)) {
      challenges.push({ title, values });
      group = undefined;
    } else if (h2hLabel.test(title) || raceLabel.test(title)) {
      group = { title, kind: h2hLabel.test(title) ? "h2h" : "races", rows: values.length ? [values] : [] };
      matchups.push(group);
    } else if (group && (/^(?:boogie booster|replacement)\b/i.test(title) || !values.length)) {
      extras.push(cells);
      if (values.length) group = undefined;
    } else if (group) {
      group.rows.push(cells);
    } else {
      extras.push(cells);
    }
  }
  const lineupRows = header < 0 ? [] : left.slice(header + 1);
  const scoreRows = lineupRows.filter(row => columns.some(col => row[col]));
  const lineupColumn = header < 0 ? -1 : shown[header].findIndex(cell => ["player", "column1"].includes(key(cell)));
  const total = finalColumn < 0 ? undefined : scoreRows.findLast(row =>
    row[finalColumn] && Number.isFinite(Number(row[finalColumn])) &&
    (lineupColumn < 0 || !row[lineupColumn] || /^total\b/i.test(row[lineupColumn])));
  const roles = lineupRoles(lineupRows, lineupColumn, total);
  return { columns, scoreRows, headers, total, finalColumn, roles, challenges, matchups, extras };
}

function node(tag, value, className) {
  const element = document.createElement(tag);
  element.textContent = value;
  if (className) element.className = className;
  return element;
}

function availableWeeks(period) {
  return tabs.filter(tab => tab.type === "GW" && tab.number >= period.start && tab.number <= period.end)
    .sort((a, b) => a.number - b.number);
}

function rosterTab(period) {
  return tabs.find(tab => tab.type === "GP" && tab.number === period?.number);
}

function publishedPeriods() {
  return periods.filter(period => rosterTab(period) || availableWeeks(period).length);
}

function renderNavigation() {
  $("periods").replaceChildren(...publishedPeriods().map(period => {
    const button = node("button", `GP ${period.number}`);
    button.type = "button";
    button.dataset.period = period.number;
    button.setAttribute("aria-pressed", String(period === activePeriod));
    button.addEventListener("click", () => {
      if (activePeriod === period) return;
      live = false;
      activePeriod = period;
      activeWeek = availableWeeks(period).at(-1);
      renderNavigation();
      $("periods").querySelector(`[data-period="${period.number}"]`)?.focus();
      renderSelection();
    });
    return button;
  }));
  const weeks = availableWeeks(activePeriod);
  $("week").replaceChildren(...weeks.map(week => new Option(`GW ${week.number}`, week.number)));
  if (!weeks.length) $("week").add(new Option("No published weeks", ""));
  $("week").disabled = !weeks.length;
  $("week").value = activeWeek?.number ?? "";
}

function renderRoster(rows) {
  const header = rows.findIndex(row => key(row[0] ?? "") === "player");
  const columns = rows[header] ?? [];
  const position = columns.findIndex(cell => key(cell) === "position");
  const team = columns.findIndex(cell => key(cell) === "team");
  const end = rows.findIndex((row, index) => index > header && !row[0]);
  const items = header < 0 ? [] : rows.slice(header + 1, end < 0 ? undefined : end);
  if (!items.length) {
    $("roster").textContent = "No squad rows published.";
    return;
  }
  const list = node("ul", "", "roster-list");
  for (const row of items) {
    const item = node("li", "");
    item.append(node("strong", row[0]));
    const details = [row[position], row[team]].filter(Boolean).join(" · ");
    if (details) item.append(node("span", details));
    list.append(item);
  }
  $("roster").replaceChildren(list);
}

function renderScores(data) {
  const { columns, headers, scoreRows, total, roles } = data;
  if (!scoreRows.length) {
    $("score-table").replaceChildren(node("p", "No score rows published.", "empty"));
    return;
  }
  const table = document.createElement("table");
  if (headers.some(Boolean)) {
    const head = table.createTHead().insertRow();
    for (const value of headers) {
      const th = node("th", value);
      th.scope = "col";
      th.dataset.field = key(value);
      head.append(th);
    }
  }
  const body = table.createTBody();
  for (const [rowIndex, row] of scoreRows.entries()) {
    const line = body.insertRow();
    if (row === total) line.className = "total";
    else if (rowIndex < 2) line.className = "manager";
    columns.forEach((col, index) => {
      const value = line.insertCell();
      const isPlayer = headers[index] === "Player";
      value.textContent = row[col] || (row === total && isPlayer ? "Total" : "");
      const role = isPlayer && roles.get(row);
      if (role) {
        value.className = `position-${role.toLowerCase()}`;
        value.title = role;
      }
    });
  }
  $("score-table").replaceChildren(table);
}

function card(title, className = "") {
  const element = node("article", "", `card ${className}`);
  if (title) element.append(node("h3", title));
  return element;
}

function metric(label, values, labelClass = "") {
  const row = node("p", "", "metric");
  const present = values.filter(Boolean);
  const numbers = present.filter(value => /^[-+−]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)%?$/.test(value));
  const text = present.filter(value => !numbers.includes(value));
  row.append(node("span", [label, ...text].filter(Boolean).join(" · "), labelClass));
  if (numbers.length) row.append(node("strong", numbers.join(" · "), "metric-value"));
  return row;
}

function renderCards(data) {
  const challenges = data.challenges.map(({ title, values }) => {
    const [score, status, ...details] = values;
    const normalized = status?.replace(/achived/i, "achieved");
    const kind = /^achieved$/i.test(normalized ?? "") ? "dc-pass" :
      /^not achieved$/i.test(normalized ?? "") ? "dc-fail" : "";
    const element = card(title, kind);
    element.append(metric(normalized, [score], "tag"));
    if (details.length) element.append(node("p", details.join(" · ")));
    return element;
  });
  $("challenges").replaceChildren(...(challenges.length ? challenges : [node("p", "No DC results published.", "empty")]));
  for (const [kind, id, empty] of [
    ["h2h", "matchups", "No H2H scores published."],
    ["races", "races", "No race scores published."]
  ]) {
    const groups = data.matchups.filter(group => group.kind === kind).map(({ title, rows }) => {
      const element = card(kind === "races" && raceLabel.test(title) ? "" : title, kind);
      for (const [label, ...values] of rows) {
        element.append(metric(label, values));
      }
      return element;
    });
    $(id).replaceChildren(...(groups.length ? groups : [node("p", empty, "empty")]));
  }
}

function renderWeek(rows) {
  const data = scoresFrom(rows);
  renderScores(data);
  renderCards(data);
  $("week-state").textContent = "";
  $("sections").hidden = false;
}

async function updateRoster({ forceRefresh = false } = {}) {
  const squad = rosterTab(activePeriod);
  const cached = squad && readCachedSheet(squad);
  if (cached) renderRoster(cached);
  else $("roster").textContent = squad ? "Loading squad…" : "No squad published for this GP.";
  if (!squad || (!forceRefresh && readCachedSheet(squad, freshFor))) return;
  try {
    const rows = await fetchSheet(squad);
    if (rosterTab(activePeriod)?.gid === squad.gid) renderRoster(rows);
  } catch {
    if (rosterTab(activePeriod)?.gid === squad.gid && !cached) $("roster").textContent = "Couldn’t load the squad.";
  }
}

async function renderSelection({ reloadRoster = true, forceRefresh = false } = {}) {
  const request = ++revision;
  const week = activeWeek;
  const cached = week && readCachedSheet(week);
  const fresh = cached && !forceRefresh && readCachedSheet(week, freshFor);

  if (cached) renderWeek(cached);
  else {
    $("sections").hidden = true;
    $("week-state").textContent = week ? "Loading results…" : "No gameweek results published for this GP.";
  }
  if (reloadRoster) updateRoster({ forceRefresh });
  if (!week || fresh) {
    void warmSelections();
    return;
  }
  try {
    const rows = await fetchSheet(week);
    if (request === revision) {
      renderWeek(rows);
      void warmSelections();
    }
  } catch {
    if (request === revision) $("week-state").textContent = cached ?
      "Refresh failed. Showing saved results." : "Couldn’t load this gameweek. Try Refresh data.";
  }
}

function applyTabs(nextTabs) {
  const previousWeek = activeWeek?.gid;
  tabs = nextTabs;
  const published = publishedPeriods();
  if (live || !published.includes(activePeriod)) activePeriod = published.at(-1);
  if (!activePeriod) throw new Error("The workbook has no supported GP or GW tabs.");
  const weeks = availableWeeks(activePeriod);
  activeWeek = (!live && weeks.find(week => week.gid === previousWeek)) || weeks.at(-1);
  renderNavigation();
  $("dashboard").hidden = false;
}

async function refresh({ forceRefresh = false } = {}) {
  if (refreshing) return;
  refreshing = true;
  $("refresh").disabled = true;
  try {
    const nextTabs = await fetchSheet();
    applyTabs(nextTabs);
    $("notice").textContent = "";
    $("notice").className = "";
    await renderSelection({ forceRefresh });
  } catch {
    $("notice").className = "error";
    $("notice").textContent = activePeriod ? "Couldn’t refresh the workbook tabs. Showing saved selections." :
      "Couldn’t connect to the published TIG workbook. Try Refresh data.";
  } finally {
    refreshing = false;
    $("refresh").disabled = false;
  }
}

if (typeof document !== "undefined") {
  $("week").addEventListener("change", () => {
    live = false;
    activeWeek = availableWeeks(activePeriod).find(week => week.number === Number($("week").value));
    renderSelection({ reloadRoster: false });
  });
  $("refresh").addEventListener("click", () => refresh({ forceRefresh: true }));
  const cachedTabs = readCachedSheet();
  if (cachedTabs?.length) {
    try {
      applyTabs(cachedTabs);
      $("notice").textContent = "";
      renderSelection();
    } catch {
      // Wait for the current tab list if the saved one has no supported tabs.
    }
  }
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 300_000);
}
