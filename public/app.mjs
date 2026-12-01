const periods = [
  { number: 1, start: 2, end: 5 },
  { number: 2, start: 6, end: 10 },
  { number: 3, start: 11, end: 30 },
  { number: 4, start: 31, end: 38 }
];
const $ = id => document.getElementById(id);
const nonempty = row => row.some(Boolean);
const dcLabel = /^DC\s*\d*\s*(?:\(|$)/i;
const h2hLabel = /^H2H\b/i;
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
const prefetching = new Set();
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

function prefetchNearbyWeeks(week, period) {
  if (!week) return;
  const weeks = availableWeeks(period);
  const index = weeks.findIndex(item => item.gid === week.gid);
  for (const neighbor of [weeks[index - 1], weeks[index + 1]]) {
    if (prefetching.size >= 2) break;
    if (!neighbor || readCachedSheet(neighbor, freshFor) || pendingSheets.has(sheetKey(neighbor))) continue;
    const id = sheetKey(neighbor);
    prefetching.add(id);
    fetchSheet(neighbor).catch(() => {}).finally(() => prefetching.delete(id));
  }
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
  const columns = Array.from({ length: boundary }, (_, i) => i)
    .filter(i => left.some(row => row[i]));
  const challenges = [];
  const matchups = [];
  const extras = [];
  let group;
  for (const row of shown) {
    const cells = row.slice(boundary).filter(Boolean);
    if (!cells.length) continue;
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
  const scoreRows = left.filter((row, index) => index !== header && nonempty(row));
  const lineupColumn = header < 0 ? -1 : shown[header].findIndex(cell => ["player", "column1"].includes(key(cell)));
  const total = finalColumn < 0 ? undefined : scoreRows.findLast(row =>
    row[finalColumn] && Number.isFinite(Number(row[finalColumn])) &&
    (lineupColumn < 0 || !row[lineupColumn] || /^total\b/i.test(row[lineupColumn])));
  const headers = columns.map(i => {
    const title = shown[header]?.[i] || "";
    return ({ column1: "Player", assignement: "Assignment", multipler: "Multiplier" })[key(title)] || title;
  });
  return { columns, scoreRows, headers, total, finalColumn, challenges, matchups, extras };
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
  return tabs.find(tab => tab.type === "GP" && tab.number === period.number);
}

function renderNavigation() {
  $("periods").replaceChildren(...periods.map(period => {
    const button = node("button", `GP ${period.number}`);
    button.type = "button";
    button.setAttribute("aria-pressed", String(period === activePeriod));
    button.append(node("span", rosterTab(period) || availableWeeks(period).length ? `GW ${period.start}–${period.end}` : "Upcoming"));
    button.addEventListener("click", () => {
      live = false;
      activePeriod = period;
      activeWeek = availableWeeks(period).at(-1);
      renderNavigation();
      $("periods").children[period.number - 1].focus();
      renderSelection();
    });
    return button;
  }));
  const weeks = availableWeeks(activePeriod);
  $("week").replaceChildren(...weeks.map(week => new Option(`GW ${week.number}`, week.number)));
  if (!weeks.length) $("week").add(new Option("No published weeks", ""));
  $("week").disabled = !weeks.length;
  $("week").value = activeWeek?.number ?? "";
  $("period-label").textContent = `GP ${activePeriod.number} · GW ${activePeriod.start}–${activePeriod.end}`;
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
    item.append(node("strong", row[0]), node("span", [row[position], row[team]].filter(Boolean).join(" · ")));
    list.append(item);
  }
  $("roster").replaceChildren(list);
}

function renderScores(data) {
  const { columns, headers, scoreRows, total, finalColumn } = data;
  $("score-total").textContent = total ? `Final score ${total[finalColumn]}` : "";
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
      head.append(th);
    }
  }
  const body = table.createTBody();
  for (const row of scoreRows) {
    const line = body.insertRow();
    if (row === total) line.className = "total";
    columns.forEach((col, index) => { line.insertCell().textContent = row[col] || (row === total && index === 0 ? "Total" : ""); });
  }
  $("score-table").replaceChildren(table);
}

function card(title, className = "") {
  const element = node("article", "", `card ${className}`);
  if (title) element.append(node("h4", title));
  return element;
}

function renderCards(data) {
  const challenges = data.challenges.map(({ title, values }) => {
    const [score, status, ...details] = values;
    const normalized = status?.replace(/achived/i, "achieved");
    const kind = /^achieved$/i.test(normalized ?? "") ? "dc-pass" :
      /^not achieved$/i.test(normalized ?? "") ? "dc-fail" : "";
    const element = card(title, kind);
    const result = node("p", "", "metric");
    result.append(node("strong", score ?? ""), node("span", normalized ?? "", "tag"));
    element.append(result);
    if (details.length) element.append(node("p", details.join(" · ")));
    return element;
  });
  $("challenges").replaceChildren(...(challenges.length ? challenges : [node("p", "No DC results published.", "empty")]));
  const matchups = data.matchups.map(({ title, kind, rows }) => {
    const element = card(title, kind);
    for (const [label, ...values] of rows) {
      const metric = node("p", "", "metric");
      metric.append(node("span", label), node("strong", values.join(" · ")));
      element.append(metric);
    }
    return element;
  });
  $("matchups").replaceChildren(...(matchups.length ? matchups : [node("p", "No Races or H2H results published.", "empty")]));
  $("extras-panel").hidden = !data.extras.length;
  $("extras").replaceChildren(...data.extras.map(([title, ...values]) => {
    const element = card(title);
    if (values.length) element.append(node("p", values.join(" · ")));
    return element;
  }));
}

function renderWeek(rows) {
  const data = scoresFrom(rows);
  renderScores(data);
  renderCards(data);
  $("week-state").textContent = "";
  $("sections").hidden = false;
}

async function renderSelection({ background = false, reloadRoster = true, forceRefresh = false } = {}) {
  const request = ++revision;
  const period = activePeriod;
  const week = activeWeek;
  const squad = rosterTab(period);
  if (!background) {
    $("sections").hidden = true;
    $("week-title").textContent = week ? `Gameweek ${week.number}` : "Gameweek results";
    $("week-state").textContent = week ? "Loading results…" : "No gameweek results published for this GP.";
    if (reloadRoster) $("roster").textContent = squad ? "Loading squad…" : "No squad published for this GP.";
  }
  if (!background) {
    const cachedRoster = squad && reloadRoster && readCachedSheet(squad);
    const cachedWeek = week && readCachedSheet(week);
    if (cachedRoster) renderRoster(cachedRoster);
    if (cachedWeek) {
      renderWeek(cachedWeek);
      if (forceRefresh || !readCachedSheet(week, freshFor)) {
        $("week-state").textContent = "Showing saved results while checking Google Sheets…";
      }
    }
  }
  const loadRoster = async () => {
    if (!squad || !reloadRoster) return;
    try {
      const rows = (!forceRefresh && readCachedSheet(squad, freshFor)) || await fetchSheet(squad);
      if (period === activePeriod && rosterTab(period)?.gid === squad.gid) renderRoster(rows);
    } catch {
      if (period === activePeriod && rosterTab(period)?.gid === squad.gid && !background && !readCachedSheet(squad)) $("roster").textContent = "Couldn’t load the squad.";
    }
  };
  const loadWeek = async () => {
    if (!week) return;
    try {
      const rows = (!forceRefresh && readCachedSheet(week, freshFor)) || await fetchSheet(week);
      if (request === revision) {
        renderWeek(rows);
        prefetchNearbyWeeks(week, period);
      }
    } catch {
      if (request === revision) $("week-state").textContent = !$("sections").hidden ? "Refresh failed. Showing the last loaded results." : "Couldn’t load this gameweek. Try Refresh data.";
    }
  };
  await Promise.all([loadRoster(), loadWeek()]);
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  $("refresh").disabled = true;
  try {
    const nextTabs = await fetchSheet();
    const previousPeriod = activePeriod;
    const previousWeek = activeWeek?.gid;
    tabs = nextTabs;
    if (live || !activePeriod) {
      activePeriod = periods.findLast(period => rosterTab(period) || availableWeeks(period).length) ?? periods[0];
    }
    const weeks = availableWeeks(activePeriod);
    activeWeek = !live && activePeriod === previousPeriod ? (weeks.find(week => week.gid === previousWeek) ?? weeks.at(-1)) : weeks.at(-1);
    renderNavigation();
    $("dashboard").hidden = false;
    const background = previousPeriod === activePeriod && previousWeek === activeWeek?.gid && !$("sections").hidden;
    await renderSelection({ background, forceRefresh: true });
    readAt = new Date();
    $("notice").className = "";
    $("notice").textContent = `Google Sheets · Checked at ${readAt.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  } catch {
    if (!readAt && !$("dashboard").hidden && $("sections").hidden && activeWeek) {
      $("week-state").textContent = "Couldn’t load this gameweek. Try Refresh data.";
      if (rosterTab(activePeriod) && !readCachedSheet(rosterTab(activePeriod))) {
        $("roster").textContent = "Couldn’t load the squad.";
      }
    }
    $("notice").className = "error";
    $("notice").textContent = (readAt || !$("sections").hidden) ? "Couldn’t refresh Google Sheets. Showing previously loaded data." :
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
  $("refresh").addEventListener("click", refresh);
  const cachedTabs = readCachedSheet();
  if (cachedTabs?.length) {
    tabs = cachedTabs;
    activePeriod = periods.findLast(period => rosterTab(period) || availableWeeks(period).length) ?? periods[0];
    activeWeek = availableWeeks(activePeriod).at(-1);
    renderNavigation();
    $("dashboard").hidden = false;
    $("week-title").textContent = activeWeek ? `Gameweek ${activeWeek.number}` : "Gameweek results";
    const squad = rosterTab(activePeriod);
    const cachedRoster = squad && readCachedSheet(squad);
    const cachedWeek = activeWeek && readCachedSheet(activeWeek);
    $("roster").textContent = squad ? "Loading squad…" : "No squad published for this GP.";
    if (cachedRoster) renderRoster(cachedRoster);
    if (cachedWeek) {
      renderWeek(cachedWeek);
      $("notice").textContent = "Showing saved results while checking Google Sheets…";
    }
  }
  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 300_000);
}
