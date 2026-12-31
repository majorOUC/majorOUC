#!/usr/bin/env node
/**
 * Generate the self-hosted cards used by the majorOUC profile README:
 *   - assets/activity.svg     contribution momentum (area chart + metrics)
 *   - assets/languages.svg    language mix (segmented bar + legend)
 *   - assets/starred-header.svg + starred-1..N.svg  recently starred repositories, one clickable row each
 *   - assets/latest.svg       recent releases + recently pushed repositories
 *   - assets/now.svg          live "now" pill driven by the latest release, repo and star
 *
 * Usage: GITHUB_TOKEN=... node scripts/generate_stats.mjs
 * The token needs read access to public data (repo scope is plenty).
 * GitHub Actions provides GITHUB_TOKEN automatically.
 */
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USERNAME = "majorOUC";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = process.env.GITHUB_TOKEN?.trim();
const MAX_STARRED = 5;

if (!TOKEN) {
  console.error("GITHUB_TOKEN is required to read contribution history.");
  process.exit(1);
}

const REST_HEADERS = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": `${USERNAME}-profile-cards`,
  Authorization: `Bearer ${TOKEN}`,
};

async function api(url, extraHeaders = {}) {
  const res = await fetch(url, { headers: { ...REST_HEADERS, ...extraHeaders } });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
  return res.json();
}

async function graphql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...REST_HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub GraphQL HTTP ${res.status}`);
  const json = await res.json();
  if (json.errors?.length) throw new Error(json.errors.map((e) => e.message).join("; "));
  return json.data;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const LANG_COLORS = {
  TypeScript: "#0A84FF",
  Java: "#FF9F0A",
  Rust: "#FF375F",
  CSS: "#BF5AF2",
  Python: "#4B8BBE",
  JavaScript: "#FFD60A",
  HTML: "#FF6B22",
  Shell: "#30D158",
  "C++": "#64D2FF",
  C: "#8E8E93",
  Vue: "#30D158",
  Go: "#64D2FF",
};
const OTHER_COLOR = "#C7C7CC";
const ICON_GRADIENTS = [
  ["#0A84FF", "#5E5CE6"],
  ["#FF9F0A", "#FF375F"],
  ["#30D158", "#0A84FF"],
  ["#BF5AF2", "#5E5CE6"],
];
const DESC_OVERRIDES = {
  "bcefghj/ai-agent-interview-guide": "A field guide to AI Agent interviews — 200+ questions, project walkthroughs and résumé templates.",
};
// English titles for release names that are authored in Chinese. New releases without an
// override fall back to the raw name when it is already English, otherwise just repo + tag.
const WORKBENCH_DESC_OVERRIDES = {
  LinuxSSH: "SSH client for Windows — terminal, SFTP, live monitoring.",
};
const RELEASE_TITLES = {
  "LinuxSSH@v0.4.6": "Recursive folder uploads",
  "LinuxSSH@v0.4.5": "Update and install folders",
  "LinuxSSH@v0.4.4": "macOS on Apple silicon and Intel",
  "LinuxSSH@v0.4.3": "Resizable file tree and in-app updates",
  "LinuxSSH@v0.4.2": "Directory tree sidebar",
  "LinuxSSH@v0.4.1": "Richer monitoring sidebar",
  "LinuxSSH@v0.4.0": "Settings, dark theme, ring monitors",
  "LinuxSSH@v0.3.2": "Terminal sessions and transfer history",
};
const CJK_RE = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const FONT_STACK = `-apple-system, BlinkMacSystemFont, "SF Pro Display", "SF Pro Text", "Helvetica Neue", "Segoe UI", "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif`;

const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll(String.fromCharCode(34), "&quot;");

const fmt = (n) => Number(n).toLocaleString("en-US");

function approxWidth(text, fontSize) {
  let width = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0) || 0;
    if ((code >= 0x2e80 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xffef)) {
      width += fontSize;
    } else if (ch === " ") {
      width += fontSize * 0.28;
    } else if ("ilI.,:;|!".includes(ch)) {
      width += fontSize * 0.26;
    } else if ("mwMW".includes(ch)) {
      width += fontSize * 0.85;
    } else {
      width += fontSize * 0.55;
    }
  }
  return width;
}

function truncate(text, maxWidth, fontSize) {
  const value = String(text);
  if (approxWidth(value, fontSize) <= maxWidth) return value;
  let out = "";
  for (const ch of value) {
    if (approxWidth(out + ch + "…", fontSize) > maxWidth) break;
    out += ch;
  }
  return out.trimEnd() + "…";
}

const formatDate = (iso) =>
  new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }).format(new Date(iso));

function monogram(name) {
  const parts = String(name).split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (parts.length >= 2) {
    if (parts[0].length <= 2) return (parts[0] + parts[1][0]).slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return String(name).replace(/[^a-zA-Z0-9]/g, "").slice(0, 2).toUpperCase() || "GH";
}

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------
const [user, repos, starredRaw] = await Promise.all([
  api(`https://api.github.com/users/${USERNAME}`),
  api(`https://api.github.com/users/${USERNAME}/repos?per_page=100&sort=pushed`),
  api(`https://api.github.com/users/${USERNAME}/starred?per_page=100&sort=created&direction=desc`, { Accept: "application/vnd.github.star+json" }),
]);

// Contribution history across the whole account lifetime (GraphQL allows one year per query).
const HISTORY_QUERY = `query ($login: String!, $from: DateTime!, $to: DateTime!) {
  user(login: $login) {
    contributionsCollection(from: $from, to: $to) {
      contributionCalendar {
        totalContributions
        weeks { contributionDays { date contributionCount weekday } }
      }
    }
  }
}`;
const now = new Date();
const dayMs = 86400000;
const dayCounts = new Map();
let totalContributions = 0;
let cursor = new Date(user.created_at);
while (cursor < now) {
  let boundary = new Date(cursor.getTime() + 364 * dayMs);
  boundary = new Date(Date.UTC(boundary.getUTCFullYear(), boundary.getUTCMonth(), boundary.getUTCDate()));
  let end = new Date(Math.min(boundary.getTime() - 1000, now.getTime()));
  if (end <= cursor) end = new Date(cursor.getTime() + 1000);
  const fromDate = cursor.toISOString().slice(0, 10);
  const toDate = end.toISOString().slice(0, 10);
  const data = await graphql(HISTORY_QUERY, { login: USERNAME, from: cursor.toISOString(), to: end.toISOString() });
  const collection = data.user?.contributionsCollection;
  const calendar = collection?.contributionCalendar;
  if (!calendar) throw new Error("GitHub returned no contribution calendar.");
  totalContributions += calendar.totalContributions;
  for (const week of calendar.weeks) {
    for (const day of week.contributionDays) {
      if (day.date >= fromDate && day.date <= toDate) dayCounts.set(day.date, day.contributionCount);
    }
  }
  cursor = new Date(end.getTime() + 1000);
}

const dayList = [...dayCounts.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
let activeDays = 0;
let longestStreak = 0;
let running = 0;
let peakDay = 0;
for (const [, count] of dayList) {
  if (count > 0) {
    activeDays += 1;
    running += 1;
    if (running > longestStreak) longestStreak = running;
    if (count > peakDay) peakDay = count;
  } else {
    running = 0;
  }
}
const todayStr = now.toISOString().slice(0, 10);
let currentStreak = 0;
let streakIdx = dayList.length - 1;
if (streakIdx >= 0 && dayList[streakIdx][0] === todayStr && dayList[streakIdx][1] === 0) streakIdx -= 1;
while (streakIdx >= 0 && dayList[streakIdx][1] > 0) {
  currentStreak += 1;
  streakIdx -= 1;
}

const monthTotals = new Map();
for (const [date, count] of dayList) {
  const key = date.slice(0, 7);
  monthTotals.set(key, (monthTotals.get(key) || 0) + count);
}
const monthly = [];
if (dayList.length) {
  const first = new Date(`${dayList[0][0]}T00:00:00Z`);
  let yy = first.getUTCFullYear();
  let mm = first.getUTCMonth();
  while (yy < now.getUTCFullYear() || (yy === now.getUTCFullYear() && mm <= now.getUTCMonth())) {
    const key = `${yy}-${String(mm + 1).padStart(2, "0")}`;
    monthly.push({ key, label: MONTHS[mm], year: yy, shortYear: String(yy).slice(2), value: monthTotals.get(key) || 0 });
    mm += 1;
    if (mm > 11) {
      mm = 0;
      yy += 1;
    }
  }
} else {
  monthly.push({ key: `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, "0")}`, label: MONTHS[now.getUTCMonth()], year: now.getUTCFullYear(), shortYear: String(now.getUTCFullYear()).slice(2), value: 0 });
}
const created = new Date(user.created_at);
const sinceLabel = `${MONTHS_LONG[created.getUTCMonth()]} ${created.getUTCFullYear()}`;

// Repositories and languages (own public repositories, excluding forks and this profile repo).
const own = repos.filter((repo) => !repo.fork && repo.name.toLowerCase() !== USERNAME.toLowerCase());
const totalStars = repos.reduce((sum, repo) => sum + (repo.stargazers_count || 0), 0);
const languageBytes = {};
for (const repo of own) {
  if (!repo.languages_url) continue;
  try {
    const langs = await api(repo.languages_url);
    for (const [name, bytes] of Object.entries(langs)) {
      languageBytes[name] = (languageBytes[name] || 0) + bytes;
    }
  } catch (err) {
    console.warn(`Skipping languages for ${repo.name}: ${err.message}`);
  }
}
const totalBytes = Object.values(languageBytes).reduce((a, b) => a + b, 0) || 1;
const sortedLanguages = Object.entries(languageBytes).sort((a, b) => b[1] - a[1]);
const mainLanguages = sortedLanguages.slice(0, 4).map(([name, bytes]) => ({
  name,
  pct: (bytes / totalBytes) * 100,
  display: Math.round((bytes / totalBytes) * 1000) / 10,
  color: LANG_COLORS[name] || "#8E8E93",
}));
const mainDisplaySum = mainLanguages.reduce((sum, lang) => sum + lang.display, 0);
const otherDisplay = Math.max(0, Math.round((100 - mainDisplaySum) * 10) / 10);
const otherPct = Math.max(0, 100 - mainLanguages.reduce((sum, lang) => sum + lang.pct, 0));
const languageRows = [...mainLanguages];
if (otherDisplay >= 0.05) {
  languageRows.push({ name: "Other", pct: otherPct, display: otherDisplay, color: OTHER_COLOR });
}
const topLanguage = languageRows[0];

// Recently starred repositories.
const starredAll = Array.isArray(starredRaw) ? starredRaw : [];
const starred = [...starredAll]
  .sort((a, b) => new Date(b.starred_at).getTime() - new Date(a.starred_at).getTime())
  .slice(0, MAX_STARRED)
  .map((item) => {
    const repo = item.repo;
    return {
      full: repo.full_name,
      owner: repo.owner?.login || repo.full_name.split("/")[0],
      name: repo.name,
      description: DESC_OVERRIDES[repo.full_name] || repo.description || "",
      language: repo.language || "",
      stars: repo.stargazers_count || 0,
      starredAt: item.starred_at,
    };
  });
const totalStarred = starredAll.length;

// Recent releases across own public repositories (latest three, newest first).
const releaseLists = await Promise.all(
  own.map(async (repo) => {
    try {
      const list = await api(`https://api.github.com/repos/${USERNAME}/${repo.name}/releases?per_page=5`);
      return list
        .filter((release) => !release.draft && !release.prerelease && release.published_at)
        .map((release) => {
          const tag = release.tag_name || "";
          const rawName = release.name || "";
          const stripped = rawName.replace(tag, "").replace(/^[\s—–\-·:]+/, "").trim();
          const title = RELEASE_TITLES[`${repo.name}@${tag}`] || (stripped && !CJK_RE.test(stripped) ? stripped : "");
          return { repo: repo.name, tag, title, publishedAt: release.published_at, url: release.html_url };
        });
    } catch (err) {
      console.warn(`Skipping releases for ${repo.name}: ${err.message}`);
      return [];
    }
  }),
);
const releases = releaseLists
  .flat()
  .sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime())
  .slice(0, 3);

// Repositories currently on the workbench (own, non-fork, newest push first).
const workbench = own
  .slice()
  .sort((a, b) => new Date(b.pushed_at).getTime() - new Date(a.pushed_at).getTime())
  .slice(0, 3)
  .map((repo) => ({
    name: repo.name,
    description: WORKBENCH_DESC_OVERRIDES[repo.name] || repo.description || "",
    language: repo.language || "",
    stars: repo.stargazers_count || 0,
    pushedAt: repo.pushed_at,
    url: repo.html_url,
  }));

// Facts for the Now pill: fixed personality line first, then live GitHub facts.
const latestRelease = releases[0] || null;
const latestProject = workbench[0] || null;
const latestStar = starred[0] || null;
const nowLines = ["brewing coffee"];
if (latestProject) nowLines.push(`building ${latestProject.name}`);
if (latestRelease) nowLines.push(`shipping ${latestRelease.repo} ${latestRelease.tag}`);
if (latestStar) nowLines.push(`just starred ${latestStar.name}`);
if (nowLines.length === 1) nowLines.push("shipping code", "tinkering with AI tools");

// ---------------------------------------------------------------------------
// assets/activity.svg
// ---------------------------------------------------------------------------
const actW = 900;
const actH = 470;
const plotLeft = 64;
const plotRight = 846;
const plotTop = 200;
const plotBottom = 346;
const maxMonth = Math.max(1, ...monthly.map((m) => m.value));
const niceMax = Math.max(10, Math.ceil(maxMonth / 10) * 10);
const xAt = (i) => (monthly.length === 1 ? plotLeft : plotLeft + (i * (plotRight - plotLeft)) / (monthly.length - 1));
const yAt = (value) => plotBottom - (value / niceMax) * (plotBottom - plotTop);
const points = monthly.map((m, i) => ({ x: xAt(i), y: yAt(m.value), label: m.label, year: m.year, shortYear: m.shortYear, value: m.value }));
let linePath = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
for (let i = 0; i < points.length - 1; i += 1) {
  const p0 = points[i - 1] || points[i];
  const p1 = points[i];
  const p2 = points[i + 1];
  const p3 = points[i + 2] || p2;
  const c1x = p1.x + (p2.x - p0.x) / 6;
  const c1y = Math.max(plotTop, Math.min(plotBottom, p1.y + (p2.y - p0.y) / 6));
  const c2x = p2.x - (p3.x - p1.x) / 6;
  const c2y = Math.max(plotTop, Math.min(plotBottom, p2.y - (p3.y - p1.y) / 6));
  linePath += ` C ${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}
const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(2)} ${plotBottom} L ${points[0].x.toFixed(2)} ${plotBottom} Z`;
const gridLines = [];
for (let value = 0; value <= niceMax; value += 10) gridLines.push(value);
const gridSvg = gridLines.map((value) => {
  const y = yAt(value);
  return `<line x1="${plotLeft}" y1="${y.toFixed(1)}" x2="${plotRight}" y2="${y.toFixed(1)}" stroke="#D2D2D7" stroke-opacity="${value === 0 ? "0.75" : "0.45"}"/><text x="${plotLeft - 14}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" class="sans" font-size="10.5" fill="#86868B">${value}</text>`;
}).join("");
const labelIndices = new Set([0, points.length - 1]);
for (let i = 0; i < points.length; i += 1) {
  if (i % 3 === 0) labelIndices.add(i);
}
const monthLabels = [...labelIndices].sort((a, b) => a - b).map((i) => {
  const pt = points[i];
  const anchor = i === 0 ? "start" : i === points.length - 1 ? "end" : "middle";
  return `<text x="${pt.x.toFixed(1)}" y="${plotBottom + 22}" text-anchor="${anchor}" class="sans" font-size="10.5" fill="#86868B">${pt.label} ’${pt.shortYear}</text>`;
}).join("");
let peakIndex = 0;
for (let i = 1; i < points.length; i += 1) if (points[i].value > points[peakIndex].value) peakIndex = i;
const peak = points[peakIndex];
const tipText = `${peak.value} in ${peak.label} ${peak.year}`;
const tipW = Math.round(approxWidth(tipText, 12) + 28);
const tipH = 26;
const tipX = Math.min(plotRight - tipW, Math.max(plotLeft, peak.x - tipW / 2));
const tipY = Math.max(plotTop - 44, peak.y - 44);
const last = points[points.length - 1];
const heroCapX = 46 + approxWidth(String(totalContributions), 72) + 16;
const metrics = [
  { value: String(user.public_repos), label: "Repositories" },
  { value: String(totalStars), label: "Stars" },
  { value: String(activeDays), label: "Active days" },
  { value: `${longestStreak} days`, label: "Longest streak" },
];
const metricsSvg = metrics.map((m, i) => {
  const x = 46 + i * 202;
  return `<text x="${x}" y="426" class="sans" font-size="26" font-weight="600" letter-spacing="-0.3" fill="#1D1D1F">${m.value}</text><text x="${x}" y="446" class="sans" font-size="12" fill="#6E6E73">${m.label}</text>`;
}).join("");
const activitySvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${actW}" height="${actH}" viewBox="0 0 ${actW} ${actH}" role="img" aria-labelledby="actTitle actDesc" text-rendering="geometricPrecision">
  <title id="actTitle">${USERNAME} contribution momentum</title>
  <desc id="actDesc">${totalContributions} public contributions since ${sinceLabel}, shown as a monthly area chart. ${activeDays} active days and a ${longestStreak}-day longest streak.</desc>
  <defs>
    <linearGradient id="abg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#F5F5F7"/>
    </linearGradient>
    <radialGradient id="aglow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#DCE9FF" stop-opacity="0.75"/>
      <stop offset="1" stop-color="#DCE9FF" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="aArea" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0A84FF" stop-opacity="0.30"/>
      <stop offset="1" stop-color="#0A84FF" stop-opacity="0.02"/>
    </linearGradient>
    <clipPath id="aclip"><rect x="6" y="6" width="888" height="${actH - 12}" rx="28"/></clipPath>
    <style>.sans { font-family: ${FONT_STACK}; }</style>
  </defs>
  <g clip-path="url(#aclip)">
    <rect x="6" y="6" width="888" height="${actH - 12}" fill="url(#abg)"/>
    <circle cx="810" cy="40" r="230" fill="url(#aglow)"/>
    <text x="46" y="60" class="sans" font-size="30" font-weight="700" letter-spacing="-0.6" fill="#1D1D1F">Momentum.</text>
    <text x="854" y="60" text-anchor="end" class="sans" font-size="13" fill="#86868B">Public contributions</text>
    <text x="46" y="148" class="sans" font-size="72" font-weight="700" letter-spacing="-2.5" fill="#1D1D1F">${totalContributions}</text>
    <text x="${heroCapX.toFixed(1)}" y="124" class="sans" font-size="18" font-weight="600" fill="#1D1D1F">contributions</text>
    <text x="${heroCapX.toFixed(1)}" y="148" class="sans" font-size="13" fill="#6E6E73">since ${sinceLabel}</text>
${gridSvg}
    <path d="${areaPath}" fill="url(#aArea)"/>
    <path d="${linePath}" fill="none" stroke="#0A84FF" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
    <line x1="${peak.x.toFixed(1)}" y1="${(tipY + tipH).toFixed(1)}" x2="${peak.x.toFixed(1)}" y2="${(peak.y - 6).toFixed(1)}" stroke="#1D1D1F" stroke-opacity="0.22"/>
    <rect x="${tipX.toFixed(1)}" y="${tipY.toFixed(1)}" width="${tipW}" height="${tipH}" rx="13" fill="#1D1D1F"/>
    <text x="${(tipX + tipW / 2).toFixed(1)}" y="${(tipY + 17).toFixed(1)}" text-anchor="middle" class="sans" font-size="12" font-weight="600" fill="#FFFFFF">${tipText}</text>
    <circle cx="${peak.x.toFixed(1)}" cy="${peak.y.toFixed(1)}" r="4.5" fill="#0A84FF" stroke="#FFFFFF" stroke-width="2"/>
    <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="5" fill="none" stroke="#0A84FF" stroke-width="1.5" opacity="0.45">
      <animate attributeName="r" values="5;14" dur="2.6s" repeatCount="indefinite"/>
      <animate attributeName="opacity" values="0.45;0" dur="2.6s" repeatCount="indefinite"/>
    </circle>
    <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="4" fill="#0A84FF" stroke="#FFFFFF" stroke-width="2"/>
${monthLabels}
    <line x1="46" y1="390" x2="854" y2="390" stroke="#E5E5EA"/>
${metricsSvg}
  </g>
  <rect x="6.5" y="6.5" width="887" height="${actH - 13}" rx="27.5" fill="none" stroke="#D2D2D7" stroke-opacity="0.65"/>
</svg>
`;

// ---------------------------------------------------------------------------
// assets/languages.svg
// ---------------------------------------------------------------------------
const langW = 900;
const langH = 212;
const trackLeft = 46;
const trackRight = 854;
const trackY = 112;
const trackH = 28;
const gap = 3;
const visibleLangs = languageRows.filter((lang) => lang.pct > 0.05);
const usableWidth = trackRight - trackLeft - gap * (visibleLangs.length - 1);
let cursorX = trackLeft;
const languageSegments = visibleLangs.map((lang) => {
  const width = (lang.pct / 100) * usableWidth;
  const rect = `<rect x="${cursorX.toFixed(1)}" y="${trackY}" width="${Math.max(width, 2).toFixed(1)}" height="${trackH}" rx="7" fill="${lang.color}"/>`;
  cursorX += width + gap;
  return rect;
}).join("");
const legendColW = (trackRight - trackLeft) / visibleLangs.length;
const languageLegend = visibleLangs.map((lang, i) => {
  const x = trackLeft + i * legendColW;
  const pctX = x + 16 + approxWidth(lang.name, 14) + 8;
  return `<circle cx="${(x + 5).toFixed(1)}" cy="167.5" r="4.5" fill="${lang.color}"/><text x="${(x + 16).toFixed(1)}" y="172" class="sans" font-size="14" font-weight="500" fill="#1D1D1F">${esc(lang.name)}</text><text x="${pctX.toFixed(1)}" y="172" class="sans" font-size="12.5" fill="#6E6E73">${lang.display.toFixed(1)}%</text>`;
}).join("");
const runner = visibleLangs[1]?.name;
const third = visibleLangs[2]?.name;
const languageSubtitle = runner
  ? `${topLanguage.name} leads at ${topLanguage.display.toFixed(1)}%${third ? `, followed by ${runner} and ${third}` : `, followed by ${runner}`}.`
  : `${topLanguage.name} accounts for ${topLanguage.display.toFixed(1)}% of the code.`;
const languageDesc = visibleLangs.map((lang) => `${lang.name} ${lang.display.toFixed(1)}%`).join(", ");
const languagesSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${langW}" height="${langH}" viewBox="0 0 ${langW} ${langH}" role="img" aria-labelledby="langTitle langDesc" text-rendering="geometricPrecision">
  <title id="langTitle">${USERNAME} language mix</title>
  <desc id="langDesc">Language distribution across public repositories: ${languageDesc}.</desc>
  <defs>
    <linearGradient id="lbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#F5F5F7"/>
    </linearGradient>
    <radialGradient id="lglow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#EDE4FF" stop-opacity="0.65"/>
      <stop offset="1" stop-color="#EDE4FF" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="lclip"><rect x="6" y="6" width="888" height="${langH - 12}" rx="28"/></clipPath>
    <style>.sans { font-family: ${FONT_STACK}; }</style>
  </defs>
  <g clip-path="url(#lclip)">
    <rect x="6" y="6" width="888" height="${langH - 12}" fill="url(#lbg)"/>
    <circle cx="830" cy="20" r="200" fill="url(#lglow)"/>
    <text x="46" y="58" class="sans" font-size="30" font-weight="700" letter-spacing="-0.6" fill="#1D1D1F">Code, in color.</text>
    <text x="854" y="58" text-anchor="end" class="sans" font-size="13" fill="#86868B">Across public repositories</text>
    <text x="46" y="86" class="sans" font-size="14" fill="#6E6E73">${languageSubtitle}</text>
${languageSegments}
${languageLegend}
  </g>
  <rect x="6.5" y="6.5" width="887" height="${langH - 13}" rx="27.5" fill="none" stroke="#D2D2D7" stroke-opacity="0.65"/>
</svg>
`;

// ---------------------------------------------------------------------------
// assets/starred-header.svg + assets/starred-1..N.svg
// ---------------------------------------------------------------------------
const starW = 900;
const starCount = starred.length;
const starHeaderH = starCount === 0 ? 132 : 104;
const starRowH = 112;
const maxStarCount = Math.max(1, ...starred.map((repo) => repo.stars));
const starCountLabel = totalStarred > MAX_STARRED ? `Latest ${starCount}` : `${starCount} ${starCount === 1 ? "repository" : "repositories"}`;
const starDesc = starCount > 0 ? starred.map((repo) => `${repo.full} by ${repo.owner}, ${repo.stars} stars, starred ${formatDate(repo.starredAt)}`).join("; ") : "No starred repositories yet.";

const starHeaderSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${starW}" height="${starHeaderH}" viewBox="0 0 ${starW} ${starHeaderH}" role="img" aria-labelledby="starHeaderTitle starHeaderDesc" text-rendering="geometricPrecision">
  <title id="starHeaderTitle">Starred lately</title>
  <desc id="starHeaderDesc">${esc(starDesc)}</desc>
  <defs>
    <linearGradient id="shbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#F5F5F7"/>
    </linearGradient>
    <radialGradient id="shglow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#DCE9FF" stop-opacity="0.7"/>
      <stop offset="1" stop-color="#DCE9FF" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="shclip"><rect x="6" y="6" width="888" height="${starHeaderH - 12}" rx="26"/></clipPath>
    <style>.sans { font-family: ${FONT_STACK}; }</style>
  </defs>
  <g clip-path="url(#shclip)">
    <rect x="6" y="6" width="888" height="${starHeaderH - 12}" fill="url(#shbg)"/>
    <circle cx="820" cy="26" r="200" fill="url(#shglow)"/>
    <text x="44" y="58" class="sans" font-size="30" font-weight="700" letter-spacing="-0.6" fill="#1D1D1F">Starred lately.</text>
    <text x="856" y="58" text-anchor="end" class="sans" font-size="13" fill="#86868B">${starCountLabel}</text>
    <text x="44" y="82" class="sans" font-size="14" fill="#6E6E73">A short list of repositories I recently starred.</text>
    ${starCount === 0 ? `<text x="44" y="114" class="sans" font-size="14" fill="#6E6E73">Nothing starred yet.</text>` : ""}
  </g>
  <rect x="6.5" y="6.5" width="887" height="${starHeaderH - 13}" rx="25.5" fill="none" stroke="#D2D2D7" stroke-opacity="0.65"/>
</svg>`;

const starRowSvgs = starred.map((repo, i) => {
  const [fromColor, toColor] = ICON_GRADIENTS[i % ICON_GRADIENTS.length];
  const gradId = `sg${i}`;
  const description = truncate(repo.description || "No description provided.", 744, 13.5);
  const language = repo.language;
  const languageColor = LANG_COLORS[language] || "#8E8E93";
  const languageBlock = language
    ? `<circle cx="117" cy="73.5" r="4" fill="${languageColor}"/><text x="127" y="78" class="sans" font-size="12" fill="#6E6E73">${esc(language)}</text>`
    : "";
  const dateX = language ? 127 + approxWidth(language, 12) + 16 : 112;
  const dateText = `Starred ${formatDate(repo.starredAt)}`;
  const numberText = fmt(repo.stars);
  const numberWidth = approxWidth(numberText, 16);
  const starX = 856 - numberWidth - 20;
  const barWidth = Math.max(6, Math.round((repo.stars / maxStarCount) * 744));
  const label = `${repo.owner} / ${repo.name}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${starW}" height="${starRowH}" viewBox="0 0 ${starW} ${starRowH}" role="img" aria-labelledby="srTitle${i} srDesc${i}" text-rendering="geometricPrecision">
  <title id="srTitle${i}">${esc(label)}</title>
  <desc id="srDesc${i}">${esc(description)} ${esc(language)}. ${repo.stars} stars. ${dateText}.</desc>
  <defs>
    <linearGradient id="sbg${i}" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#F5F5F7"/>
    </linearGradient>
    <radialGradient id="sglow${i}" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#DCE9FF" stop-opacity="0.7"/>
      <stop offset="1" stop-color="#DCE9FF" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${gradId}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${fromColor}"/><stop offset="1" stop-color="${toColor}"/></linearGradient>
    <clipPath id="sclip${i}"><rect x="6" y="6" width="888" height="${starRowH - 12}" rx="26"/></clipPath>
    <style>.sans { font-family: ${FONT_STACK}; }</style>
  </defs>
  <g clip-path="url(#sclip${i})">
    <rect x="6" y="6" width="888" height="${starRowH - 12}" fill="url(#sbg${i})"/>
    <circle cx="820" cy="24" r="190" fill="url(#sglow${i})"/>
    <rect x="44" y="18" width="52" height="52" rx="15" fill="url(#${gradId})"/>
    <text x="70" y="52" text-anchor="middle" class="sans" font-size="19" font-weight="700" fill="#FFFFFF">${monogram(repo.name)}</text>
    <text x="112" y="38" class="sans" font-size="17" fill="#6E6E73"><tspan font-weight="500">${esc(repo.owner)}</tspan><tspan fill="#86868B"> / </tspan><tspan font-weight="600" fill="#1D1D1F">${esc(repo.name)}</tspan></text>
    <path d="M8 1.2l1.94 3.93 4.34.63-3.14 3.06.74 4.32L8 11.1l-3.88 2.04.74-4.32L1.72 5.76l4.34-.63L8 1.2z" fill="#FF9F0A" transform="translate(${starX.toFixed(1)} 24) scale(0.875)"/>
    <text x="856" y="38" text-anchor="end" class="sans" font-size="16" font-weight="600" fill="#1D1D1F">${numberText}</text>
    <text x="112" y="60" class="sans" font-size="13.5" fill="#6E6E73">${esc(description)}</text>
    ${languageBlock}
    <text x="${dateX.toFixed(1)}" y="78" class="sans" font-size="12" fill="#86868B">${dateText}</text>
    <rect x="112" y="91" width="744" height="5" rx="2.5" fill="#E8E8ED"/>
    <rect x="112" y="91" width="${barWidth}" height="5" rx="2.5" fill="url(#${gradId})"/>
  </g>
  <rect x="6.5" y="6.5" width="887" height="${starRowH - 13}" rx="25.5" fill="none" stroke="#D2D2D7" stroke-opacity="0.65"/>
</svg>`;
});

// ---------------------------------------------------------------------------
// assets/now.svg  (data-driven "now" pill)
// ---------------------------------------------------------------------------
const nowW = 900;
const nowH = 76;
const nowLinesShown = nowLines.map((line) => truncate(line, 400, 16));
const nowCount = nowLinesShown.length;
const nowStep = 34;
const nowSeg = 1 / nowCount;
const nowValues = [];
const nowKeyTimes = [];
for (let k = 0; k < nowCount; k += 1) {
  nowValues.push(`0 ${-nowStep * k}`, `0 ${-nowStep * k}`);
  nowKeyTimes.push((k * nowSeg).toFixed(3), (k * nowSeg + nowSeg * 0.85).toFixed(3));
}
nowValues.push(`0 ${-nowStep * nowCount}`, "0 0");
nowKeyTimes.push((nowCount * nowSeg * 0.97).toFixed(3), "1");
const nowTextEls = [...nowLinesShown, nowLinesShown[0]]
  .map((line, i) => `<text x="248" y="${46 + i * nowStep}" class="sans line" fill="#1D1D1F">${esc(line)}</text>`)
  .join("\n      ");
const nowEqBars = [
  { x: 672, heights: "6;14;8;16;6", dur: "1.2s" },
  { x: 679, heights: "15;6;13;5;15", dur: "1.5s" },
  { x: 686, heights: "9;16;6;12;9", dur: "1.05s" },
  { x: 693, heights: "12;5;15;7;12", dur: "1.35s" },
]
  .map((bar) => {
    const hs = bar.heights.split(";").map(Number);
    const ys = hs.map((h) => 49 - h).join(";");
    return `<rect x="${bar.x}" y="34" width="3.5" height="8" rx="1.75" fill="#0A84FF"><animate attributeName="height" values="${bar.heights}" dur="${bar.dur}" repeatCount="indefinite"/><animate attributeName="y" values="${ys}" dur="${bar.dur}" repeatCount="indefinite"/></rect>`;
  })
  .join("\n  ");
const nowSteamEls = [
  { x: 213, y: 31, delay: "0s", dur: "2.8s" },
  { x: 220, y: 29, delay: "0.6s", dur: "3.1s" },
  { x: 227, y: 31, delay: "1.1s", dur: "2.6s" },
]
  .map((st) => `<rect x="${st.x}" y="${st.y}" width="2.5" height="4" fill="#FFFFFF" opacity="0.75"><animate attributeName="opacity" values="0.75;0.45;0" dur="${st.dur}" begin="${st.delay}" repeatCount="indefinite"/><animateTransform attributeName="transform" type="translate" values="0 0;0 -7" dur="${st.dur}" begin="${st.delay}" repeatCount="indefinite"/></rect>`)
  .join("\n    ");
const nowSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${nowW}" height="${nowH}" viewBox="0 0 ${nowW} ${nowH}" role="img" aria-labelledby="nowTitle nowDesc" text-rendering="geometricPrecision">
  <title id="nowTitle">Now</title>
  <desc id="nowDesc">${esc(nowLinesShown.join("; "))}.</desc>
  <defs>
    <linearGradient id="nowIcon" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#0A84FF"/>
      <stop offset="0.55" stop-color="#5E5CE6"/>
      <stop offset="1" stop-color="#BF5AF2"/>
    </linearGradient>
    <linearGradient id="nowBg" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#F5F5F7"/>
    </linearGradient>
    <clipPath id="nowWindow"><rect x="248" y="29" width="404" height="26"/></clipPath>
    <clipPath id="nowTile"><rect x="206" y="23" width="30" height="30" rx="9"/></clipPath>
    <style>
      .sans { font-family: ${FONT_STACK}; }
      .line { font-size: 16px; font-weight: 500; }
    </style>
  </defs>

  <rect x="190" y="14" width="520" height="48" rx="24" fill="url(#nowBg)" stroke="#D2D2D7" stroke-opacity="0.65"/>
  <g clip-path="url(#nowTile)">
    <rect x="206" y="23" width="30" height="30" fill="url(#nowIcon)"/>
    <rect x="212" y="35" width="14" height="4" fill="#5B3A22"/>
    <rect x="212" y="39" width="14" height="8" fill="#FFFFFF"/>
    <rect x="226" y="38" width="4" height="2" fill="#FFFFFF"/>
    <rect x="230" y="38" width="2" height="7" fill="#FFFFFF"/>
    <rect x="226" y="44" width="4" height="2" fill="#FFFFFF"/>
    ${nowSteamEls}
  </g>

  <g clip-path="url(#nowWindow)">
    <g>
      <animateTransform attributeName="transform" type="translate" values="${nowValues.join(";")}" keyTimes="${nowKeyTimes.join(";")}" dur="${nowCount * 3.5}s" repeatCount="indefinite"/>
      ${nowTextEls}
    </g>
  </g>
  ${nowEqBars}
</svg>`;

// ---------------------------------------------------------------------------
// assets/latest.svg  (recent releases + workbench)
// ---------------------------------------------------------------------------
const latestW = 900;
const latestH = 300;
const releaseEmpty = releases.length === 0;
const releaseRows = [];
for (let i = 0; i < 3; i += 1) {
  const release = releases[i];
  if (!release) continue;
  const y = 146 + i * 52;
  const repoW = approxWidth(release.repo, 14.5);
  const dateText = formatDate(release.publishedAt);
  const title = truncate(release.title || "Release published", 382, 13);
  const tagX = 46 + repoW + 8;
  releaseRows.push(`<text x="46" y="${y}" class="sans" font-size="14.5" font-weight="600" fill="#1D1D1F">${esc(release.repo)}</text><text x="${tagX.toFixed(1)}" y="${y}" class="sans" font-size="13.5" font-weight="600" fill="#0A84FF">${esc(release.tag)}</text><text x="432" y="${y}" text-anchor="end" class="sans" font-size="11.5" fill="#86868B">${esc(dateText)}</text><text x="46" y="${y + 19}" class="sans" font-size="13" fill="#6E6E73">${esc(title)}</text>`);
}
const workbenchRows = [];
for (let i = 0; i < 3; i += 1) {
  const repo = workbench[i];
  if (!repo) continue;
  const y = 146 + i * 52;
  const nameW = approxWidth(repo.name, 14.5);
  const langColor = LANG_COLORS[repo.language] || "#8E8E93";
  const langX = 478 + nameW + 12;
  const langBlock = repo.language
    ? `<circle cx="${(langX + 3.5).toFixed(1)}" cy="${(y - 4.5).toFixed(1)}" r="3.5" fill="${langColor}"/><text x="${(langX + 11).toFixed(1)}" y="${y}" class="sans" font-size="11.5" fill="#6E6E73">${esc(repo.language)}</text>`
    : "";
  const desc = truncate(repo.description || "No description yet.", 376, 12.5);
  workbenchRows.push(`<text x="478" y="${y}" class="sans" font-size="14.5" font-weight="600" fill="#1D1D1F">${esc(repo.name)}</text>${langBlock}<text x="854" y="${y}" text-anchor="end" class="sans" font-size="11.5" fill="#86868B">${esc(formatDate(repo.pushedAt))}</text><text x="478" y="${y + 19}" class="sans" font-size="12.5" fill="#6E6E73">${esc(desc)}</text>`);
}
const latestDesc = [
  releases.length ? `Latest releases: ${releases.map((r) => `${r.repo} ${r.tag}${r.title ? ` (${r.title})` : ""}`).join("; ")}.` : "No releases yet.",
  workbench.length ? `On the workbench: ${workbench.map((w) => `${w.name}${w.language ? ` (${w.language})` : ""}, pushed ${formatDate(w.pushedAt)}`).join("; ")}.` : "No repositories yet.",
].join(" ");
const latestSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${latestW}" height="${latestH}" viewBox="0 0 ${latestW} ${latestH}" role="img" aria-labelledby="latestTitle latestDesc" text-rendering="geometricPrecision">
  <title id="latestTitle">Latest</title>
  <desc id="latestDesc">${esc(latestDesc)}</desc>
  <defs>
    <linearGradient id="ltbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#FFFFFF"/>
      <stop offset="1" stop-color="#F5F5F7"/>
    </linearGradient>
    <radialGradient id="ltglow" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#DCE9FF" stop-opacity="0.7"/>
      <stop offset="1" stop-color="#DCE9FF" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="ltclip"><rect x="6" y="6" width="888" height="${latestH - 12}" rx="28"/></clipPath>
    <style>.sans { font-family: ${FONT_STACK}; }</style>
  </defs>
  <g clip-path="url(#ltclip)">
    <rect x="6" y="6" width="888" height="${latestH - 12}" fill="url(#ltbg)"/>
    <circle cx="820" cy="26" r="200" fill="url(#ltglow)"/>
    <text x="46" y="60" class="sans" font-size="30" font-weight="700" letter-spacing="-0.6" fill="#1D1D1F">Latest.</text>
    <text x="854" y="60" text-anchor="end" class="sans" font-size="13" fill="#86868B">Updated daily from GitHub</text>
    <text x="46" y="86" class="sans" font-size="14" fill="#6E6E73">Fresh from the workbench — releases and code in motion.</text>
    <line x1="450" y1="104" x2="450" y2="266" stroke="#E5E5EA"/>
    <text x="46" y="116" class="sans" font-size="11" font-weight="600" letter-spacing="1.2" fill="#86868B">RECENT RELEASES</text>
    <text x="478" y="116" class="sans" font-size="11" font-weight="600" letter-spacing="1.2" fill="#86868B">ON THE WORKBENCH</text>
    ${releaseEmpty ? `<text x="46" y="150" class="sans" font-size="13" fill="#86868B">No releases yet.</text>` : releaseRows.join("\n    ")}
    ${workbench.length === 0 ? `<text x="478" y="150" class="sans" font-size="13" fill="#86868B">No repositories yet.</text>` : workbenchRows.join("\n    ")}
  </g>
  <rect x="6.5" y="6.5" width="887" height="${latestH - 13}" rx="27.5" fill="none" stroke="#D2D2D7" stroke-opacity="0.65"/>
</svg>`;

// ---------------------------------------------------------------------------
// Dark theme variants
// ---------------------------------------------------------------------------
// Light templates are the single source of truth. Dark variants are derived with
// a deterministic palette swap so both themes stay structurally identical.
function makeDark(svg) {
  const q = String.fromCharCode(34);
  let out = svg;
  const swap = (from, to) => {
    out = out.replaceAll(from, to);
  };
  swap(`stop-color=${q}#FFFFFF${q}/>`, `stop-color=${q}#171D27${q}/>`);
  swap(`stop-color=${q}#F5F5F7${q}/>`, `stop-color=${q}#0E131B${q}/>`);
  swap(`stop-color=${q}#0A84FF${q} stop-opacity=${q}0.30${q}`, `stop-color=${q}#4DA3FF${q} stop-opacity=${q}0.34${q}`);
  swap(`stop-color=${q}#0A84FF${q} stop-opacity=${q}0.02${q}`, `stop-color=${q}#4DA3FF${q} stop-opacity=${q}0.03${q}`);
  swap(`stop-color=${q}#DCE9FF${q} stop-opacity=${q}0.75${q}`, `stop-color=${q}#4DA3FF${q} stop-opacity=${q}0.14${q}`);
  swap(`stop-color=${q}#DCE9FF${q} stop-opacity=${q}0.7${q}`, `stop-color=${q}#4DA3FF${q} stop-opacity=${q}0.14${q}`);
  swap(`stop-color=${q}#DCE9FF${q} stop-opacity=${q}0${q}`, `stop-color=${q}#4DA3FF${q} stop-opacity=${q}0${q}`);
  swap(`stop-color=${q}#EDE4FF${q} stop-opacity=${q}0.65${q}`, `stop-color=${q}#5E5CE6${q} stop-opacity=${q}0.16${q}`);
  swap(`stop-color=${q}#EDE4FF${q} stop-opacity=${q}0${q}`, `stop-color=${q}#5E5CE6${q} stop-opacity=${q}0${q}`);
  swap(`height=${q}26${q} rx=${q}13${q} fill=${q}#1D1D1F${q}`, `height=${q}26${q} rx=${q}13${q} fill=${q}#F5F5F7${q}`);
  swap(`font-size=${q}12${q} font-weight=${q}600${q} fill=${q}#FFFFFF${q}`, `font-size=${q}12${q} font-weight=${q}600${q} fill=${q}#111318${q}`);
  swap(`stroke=${q}#1D1D1F${q} stroke-opacity=${q}0.22${q}`, `stroke=${q}#F5F5F7${q} stroke-opacity=${q}0.28${q}`);
  swap(`fill=${q}#1D1D1F${q}`, `fill=${q}#F5F5F7${q}`);
  swap(`fill=${q}#6E6E73${q}`, `fill=${q}#A1A1A6${q}`);
  swap(`fill=${q}#86868B${q}`, `fill=${q}#8E8E93${q}`);
  swap(`stroke=${q}#D2D2D7${q} stroke-opacity=${q}0.75${q}`, `stroke=${q}#FFFFFF${q} stroke-opacity=${q}0.18${q}`);
  swap(`stroke=${q}#D2D2D7${q} stroke-opacity=${q}0.45${q}`, `stroke=${q}#FFFFFF${q} stroke-opacity=${q}0.09${q}`);
  swap(`stroke=${q}#D2D2D7${q} stroke-opacity=${q}0.65${q}`, `stroke=${q}#FFFFFF${q} stroke-opacity=${q}0.14${q}`);
  swap(`stroke=${q}#E5E5EA${q}`, `stroke=${q}#FFFFFF${q} stroke-opacity=${q}0.10${q}`);
  swap(`fill=${q}#E8E8ED${q}`, `fill=${q}#FFFFFF${q} fill-opacity=${q}0.10${q}`);
  swap(`fill=${q}#C7C7CC${q}`, `fill=${q}#8E8E93${q}`);
  swap(`stroke=${q}#FFFFFF${q} stroke-width=${q}2${q}`, `stroke=${q}#0E131B${q} stroke-width=${q}2${q}`);
  return out.replaceAll("#0A84FF", "#4DA3FF");
}

// ---------------------------------------------------------------------------
// Write
// ---------------------------------------------------------------------------
const assetsDir = resolve(ROOT, "assets");
await mkdir(assetsDir, { recursive: true });
await writeFile(resolve(assetsDir, "activity.svg"), activitySvg, "utf8");
await writeFile(resolve(assetsDir, "languages.svg"), languagesSvg, "utf8");
await writeFile(resolve(assetsDir, "activity-dark.svg"), makeDark(activitySvg), "utf8");
await writeFile(resolve(assetsDir, "languages-dark.svg"), makeDark(languagesSvg), "utf8");
await writeFile(resolve(assetsDir, "now.svg"), nowSvg, "utf8");
await writeFile(resolve(assetsDir, "now-dark.svg"), makeDark(nowSvg), "utf8");
await writeFile(resolve(assetsDir, "latest.svg"), latestSvg, "utf8");
await writeFile(resolve(assetsDir, "latest-dark.svg"), makeDark(latestSvg), "utf8");
await writeFile(resolve(assetsDir, "starred-header.svg"), starHeaderSvg, "utf8");
await writeFile(resolve(assetsDir, "starred-header-dark.svg"), makeDark(starHeaderSvg), "utf8");
const expectedStarredFiles = new Set(["starred-header.svg", "starred-header-dark.svg"]);
for (let i = 0; i < starRowSvgs.length; i += 1) {
  const n = i + 1;
  const lightName = `starred-${n}.svg`;
  const darkName = `starred-${n}-dark.svg`;
  expectedStarredFiles.add(lightName);
  expectedStarredFiles.add(darkName);
  await writeFile(resolve(assetsDir, lightName), starRowSvgs[i], "utf8");
  await writeFile(resolve(assetsDir, darkName), makeDark(starRowSvgs[i]), "utf8");
}
for (const file of await readdir(assetsDir)) {
  if (/^starred(?:-\d+)?(?:-dark)?\.svg$/.test(file) && !expectedStarredFiles.has(file)) {
    await rm(resolve(assetsDir, file), { force: true });
    console.log(`Removed stale ${file}`);
  }
}
// Keep the linked rows in README in sync with the newest starred repositories.
const readmePath = resolve(ROOT, "README.md");
let readmeSource = await readFile(readmePath, "utf8");
const originalReadme = readmeSource;
const starStart = "<!-- STARRED:START -->";
const starEnd = "<!-- STARRED:END -->";
const startPos = readmeSource.indexOf(starStart);
const endPos = readmeSource.indexOf(starEnd);
if (startPos >= 0 && endPos > startPos) {
  const section = [];
  section.push('<p align="center">');
  section.push('  <picture>');
  section.push('    <source media="(prefers-color-scheme: dark)" srcset="./assets/starred-header-dark.svg" />');
  section.push('    <img src="./assets/starred-header.svg" alt="Starred lately — repositories I recently starred" width="100%" />');
  section.push("  </picture>");
  section.push("</p>");
  starred.forEach((repo, i) => {
    const n = i + 1;
    section.push("");
    section.push('<p align="center">');
    section.push(`  <a href="https://github.com/${repo.full}">`);
    section.push("    <picture>");
    section.push(`      <source media="(prefers-color-scheme: dark)" srcset="./assets/starred-${n}-dark.svg" />`);
    section.push(`      <img src="./assets/starred-${n}.svg" alt="${esc(repo.owner)} / ${esc(repo.name)} — ${repo.stars} stars" width="100%" />`);
    section.push("    </picture>");
    section.push("  </a>");
    section.push("</p>");
  });
  readmeSource = readmeSource.slice(0, startPos + starStart.length) + "\n" + section.join("\n") + "\n" + readmeSource.slice(endPos);
} else {
  console.warn("README starred markers not found; README not updated.");
}

// Keep the Now pill alt text and the Latest card + links in sync with the data.
function syncReadmeSection(source, startMarker, endMarker, inner, label) {
  const a = source.indexOf(startMarker);
  const b = source.indexOf(endMarker);
  if (a < 0 || b < a) {
    console.warn(`README ${label} markers not found; README not updated.`);
    return source;
  }
  return source.slice(0, a + startMarker.length) + "\n" + inner + "\n" + source.slice(b);
}
const nowBlock = [
  '<div align="center">',
  '  <picture>',
  '    <source media="(prefers-color-scheme: dark)" srcset="./assets/now-dark.svg" />',
  `    <img src="./assets/now.svg" alt="${esc(`Now: ${nowLinesShown.join("; ")}`)}" />`,
  '  </picture>',
  '</div>',
].join("\n");
readmeSource = syncReadmeSection(readmeSource, "<!-- NOW:START -->", "<!-- NOW:END -->", nowBlock, "NOW");
const latestLink = latestRelease
  ? `<a href="${latestRelease.url}">${esc(latestRelease.repo)} ${esc(latestRelease.tag)}</a> &nbsp;·&nbsp; `
  : "";
const latestBlock = [
  '<div align="center">',
  '  <picture>',
  '    <source media="(prefers-color-scheme: dark)" srcset="./assets/latest-dark.svg" />',
  `    <img src="./assets/latest.svg" alt="${esc(latestDesc)}" width="100%" />`,
  '  </picture>',
  '</div>',
  `<p align="center"><sub>${latestLink}<a href="https://github.com/${USERNAME}?tab=repositories">All repositories</a></sub></p>`,
].join("\n");
readmeSource = syncReadmeSection(readmeSource, "<!-- LATEST:START -->", "<!-- LATEST:END -->", latestBlock, "LATEST");
if (readmeSource !== originalReadme) {
  await writeFile(readmePath, readmeSource, "utf8");
  console.log("Updated README now/latest/starred sections.");
}
console.log("Wrote light and dark variants for activity, languages, now, latest and starred cards.");
console.log(`  contributions: ${totalContributions} since ${sinceLabel}; active days ${activeDays}; longest streak ${longestStreak}; peak day ${peakDay}; current streak ${currentStreak}`);
console.log(`  languages: ${visibleLangs.map((lang) => `${lang.name} ${lang.display.toFixed(1)}%`).join(", ")}`);
console.log(`  starred: ${starred.map((repo) => `${repo.full} (${repo.stars} stars, ${repo.starredAt.slice(0, 10)})`).join("; ")}`);
console.log(`  releases: ${releases.map((r) => `${r.repo} ${r.tag}${r.title ? ` — ${r.title}` : ""}`).join("; ") || "(none)"}`);
console.log(`  now: ${nowLinesShown.join("; ")}`);
