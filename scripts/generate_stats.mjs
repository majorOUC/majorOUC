#!/usr/bin/env node
/**
 * Generate the self-hosted GitHub stat cards used by the majorOUC profile README:
 *   - assets/stats.svg          KPI tiles, language donut, monthly contribution bars
 *   - assets/contributions.svg  12-month contribution heatmap, totals and streaks
 *
 * Usage: node scripts/generate_stats.mjs
 * Optional: set GITHUB_TOKEN to enable the GraphQL contribution calendar and
 * raise the REST API rate limit. GitHub Actions provides it automatically.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USERNAME = "majorOUC";
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TOKEN = process.env.GITHUB_TOKEN?.trim();

const headers = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": `${USERNAME}-profile-stats`,
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
};

async function api(url) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`GitHub API ${res.status} for ${url}`);
  return res.json();
}

async function fetchContributionCalendar() {
  if (!TOKEN) return null;
  const query = `query ($login: String!) {
    user(login: $login) {
      contributionsCollection {
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays { date contributionCount weekday }
          }
        }
      }
    }
  }`;
  try {
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { login: USERNAME } }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (json.errors?.length) throw new Error(json.errors.map((e) => e.message).join("; "));
    const calendar = json.data?.user?.contributionsCollection?.contributionCalendar;
    if (!calendar?.weeks?.length) throw new Error("empty contribution calendar");
    return calendar;
  } catch (err) {
    console.warn(`Contribution calendar unavailable: ${err.message}`);
    return null;
  }
}

const LABELS = { MyCoffeeBean: "Coffee Atlas" };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const HEAT_COLORS = ["#161f30", "#0e4c6b", "#0e7490", "#22d3ee", "#a5f3fc"];
const LANG_COLORS = {
  TypeScript: "#3178c6",
  Rust: "#dea584",
  Java: "#b07219",
  Python: "#3572a5",
  JavaScript: "#f1e05a",
  CSS: "#563d7c",
  HTML: "#e34c26",
  SCSS: "#c6538c",
  Shell: "#89e051",
  "C++": "#f34b7d",
  C: "#555555",
  Vue: "#41b883",
  Go: "#00ADD8",
};

const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll(String.fromCharCode(34), "&quot;");

const compact = (n) =>
  n >= 1000 ? `${(n / 1000).toFixed(n % 1000 === 0 ? 0 : 1)}k` : String(n);
const fmt = (n) => Number(n).toLocaleString("en-US");

const [user, repos, calendar] = await Promise.all([
  api(`https://api.github.com/users/${USERNAME}`),
  api(`https://api.github.com/users/${USERNAME}/repos?per_page=100&sort=pushed`),
  fetchContributionCalendar(),
]);

// Exclude forks and this profile repository itself from language and activity stats.
const own = repos.filter(
  (repo) => !repo.fork && repo.name.toLowerCase() !== USERNAME.toLowerCase()
);
const stars = repos.reduce((sum, repo) => sum + (repo.stargazers_count || 0), 0);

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
const topLangs = Object.entries(languageBytes)
  .sort((a, b) => b[1] - a[1])
  .slice(0, 4)
  .map(([name, bytes]) => ({ name, pct: (bytes / totalBytes) * 100 }));
const summary = topLangs.map((lang) => `${lang.name} ${lang.pct.toFixed(1)}%`).join(", ") || "none yet";

// Contribution calendar processing.
let days = [];
let weeks = [];
let monthly = [];
let totalContrib = null;
let currentStreak = 0;
let longestStreak = 0;
let maxDay = 1;
const todayStr = new Date().toISOString().slice(0, 10);
if (calendar) {
  weeks = calendar.weeks.slice(-53).map((week) => week.contributionDays);
  days = weeks.flat().filter((day) => day.date <= todayStr).sort((a, b) => (a.date < b.date ? -1 : 1));
  totalContrib = calendar.totalContributions;
  let run = 0;
  for (const day of days) {
    if (day.contributionCount > 0) {
      run += 1;
      if (run > longestStreak) longestStreak = run;
    } else {
      run = 0;
    }
  }
  let end = days.length - 1;
  if (end >= 0 && days[end].date === todayStr && days[end].contributionCount === 0) end -= 1;
  while (end >= 0 && days[end].contributionCount > 0) {
    currentStreak += 1;
    end -= 1;
  }
  maxDay = Math.max(1, ...days.map((day) => day.contributionCount));
  const byMonth = new Map();
  for (const day of days) {
    const key = day.date.slice(0, 7);
    byMonth.set(key, (byMonth.get(key) || 0) + day.contributionCount);
  }
  monthly = [...byMonth.keys()].sort().slice(-12).map((key) => ({
    key,
    label: MONTHS[Number(key.slice(5, 7)) - 1],
    value: byMonth.get(key),
  }));
}

const monoClass = `.mono { font-family: "JetBrains Mono", "Fira Code", "Cascadia Code", Consolas, "Liberation Mono", monospace; }`;
const sansClass = `.sans { font-family: "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif; }`;

// ---------------------------------------------------------------------------
// assets/stats.svg — KPI tiles, language donut, monthly contribution bars
// ---------------------------------------------------------------------------
const kpiItems = [
  { label: "PUBLIC REPOS", value: compact(user.public_repos) },
  { label: "TOTAL STARS", value: compact(stars) },
  { label: "FOLLOWERS", value: compact(user.followers) },
  { label: "CONTRIBUTIONS · 1Y", value: totalContrib === null ? "—" : compact(totalContrib) },
];
const kpiTiles = kpiItems
  .map((item, i) => {
    const x = 40 + i * 209;
    return `
    <g>
      <rect x="${x}" y="68" width="193" height="78" rx="12" fill="#ffffff" fill-opacity="0.04" stroke="#7dd3fc" stroke-opacity="0.16"/>
      <text x="${x + 16}" y="94" class="mono" font-size="10" fill="#7c93b8" letter-spacing="1.5">${item.label}</text>
      <text x="${x + 16}" y="136" class="sans" font-size="34" font-weight="800" fill="url(#sNum)">${item.value}</text>
    </g>`;
  })
  .join("");

const donutC = 2 * Math.PI * 62;
let donutOffset = 0;
const donutSegs = topLangs.map((lang) => {
  const dash = (lang.pct / 100) * donutC;
  const seg = Math.max(dash - 2, 1);
  const color = LANG_COLORS[lang.name] || "#64748b";
  const circle = `<circle cx="150" cy="284" r="62" fill="none" stroke="${color}" stroke-width="24" stroke-dasharray="${seg.toFixed(2)} ${(donutC - seg).toFixed(2)}" stroke-dashoffset="${(-donutOffset).toFixed(2)}" transform="rotate(-90 150 284)"/>`;
  donutOffset += dash;
  return circle;
});
const legendRows = topLangs
  .map((lang, i) => {
    const y = 246 + i * 26;
    const color = LANG_COLORS[lang.name] || "#64748b";
    return `
    <circle cx="276" cy="${y - 4}" r="4" fill="${color}"/>
    <text x="290" y="${y}" class="sans" font-size="13" fill="#e2e8f0">${esc(lang.name)}</text>
    <text x="470" y="${y}" text-anchor="end" class="mono" font-size="12" fill="#94a3b8">${lang.pct.toFixed(1)}%</text>`;
  })
  .join("");

let barsSvg = "";
if (monthly.length) {
  const maxMonth = Math.max(1, ...monthly.map((m) => m.value));
  const baseY = 352;
  const maxH = 108;
  const left = 520;
  const right = 860;
  const grid = [0.25, 0.5, 0.75, 1]
    .map((f) => {
      const y = baseY - maxH * f;
      return `<line x1="${left}" y1="${y.toFixed(1)}" x2="${right}" y2="${y.toFixed(1)}" stroke="#ffffff" stroke-opacity="0.07"/><text x="${left - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="mono" font-size="9" fill="#55657d">${Math.round(maxMonth * f)}</text>`;
    })
    .join("");
  const slot = (right - left) / monthly.length;
  const barW = Math.min(18, slot - 8);
  const bars = monthly
    .map((m, i) => {
      const x = left + i * slot + (slot - barW) / 2;
      const h = m.value > 0 ? Math.max(4, (m.value / maxMonth) * maxH) : 2;
      const y = baseY - h;
      const fill = m.value > 0 ? "url(#barGrad)" : "#ffffff";
      const fillOpacity = m.value > 0 ? "" : ` fill-opacity="0.08"`;
      const valueText = m.value > 0
        ? `<text x="${(x + barW / 2).toFixed(1)}" y="${(y - 5).toFixed(1)}" text-anchor="middle" class="mono" font-size="9" fill="#94a3b8">${m.value}</text>`
        : "";
      return `${valueText}<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW}" height="${h.toFixed(1)}" rx="3" fill="${fill}"${fillOpacity}/><text x="${(left + i * slot + slot / 2).toFixed(1)}" y="368" text-anchor="middle" class="mono" font-size="9" fill="#7c93b8">${m.label}</text>`;
    })
    .join("");
  barsSvg = `${grid}<line x1="${left}" y1="${baseY}" x2="${right}" y2="${baseY}" stroke="#ffffff" stroke-opacity="0.14"/>${bars}`;
} else {
  barsSvg = `<text x="690" y="300" text-anchor="middle" class="mono" font-size="12" fill="#64748b">Needs GITHUB_TOKEN for the contribution calendar</text>`;
}

const statsSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="392" viewBox="0 0 900 392" role="img" aria-labelledby="statsTitle statsDesc">
  <title id="statsTitle">${USERNAME} GitHub overview</title>
  <desc id="statsDesc">${user.public_repos} public repositories, ${stars} stars, ${user.followers} followers, ${totalContrib === null ? "contribution data unavailable" : totalContrib + " contributions in the last year"}. Top languages: ${summary}.</desc>
  <defs>
    <linearGradient id="sbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#050b18"/>
      <stop offset="0.55" stop-color="#0a1a36"/>
      <stop offset="1" stop-color="#0a2743"/>
    </linearGradient>
    <linearGradient id="sNum" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#67e8f9"/>
      <stop offset="0.55" stop-color="#93c5fd"/>
      <stop offset="1" stop-color="#c4b5fd"/>
    </linearGradient>
    <linearGradient id="barGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#22d3ee"/>
      <stop offset="1" stop-color="#6366f1"/>
    </linearGradient>
    <radialGradient id="sglowA" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#38bdf8" stop-opacity="0.35"/>
      <stop offset="1" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="sglowB" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#8b5cf6" stop-opacity="0.30"/>
      <stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/>
    </radialGradient>
    <pattern id="sgrid" width="36" height="36" patternUnits="userSpaceOnUse">
      <path d="M 36 0 L 0 0 0 36" fill="none" stroke="#93c5fd" stroke-opacity="0.05" stroke-width="1"/>
    </pattern>
    <clipPath id="scard"><rect width="900" height="392" rx="18"/></clipPath>
    <style>
      ${monoClass}
      ${sansClass}
    </style>
  </defs>
  <g clip-path="url(#scard)">
    <rect width="900" height="392" fill="url(#sbg)"/>
    <rect width="900" height="392" fill="url(#sgrid)"/>
    <circle cx="820" cy="10" r="210" fill="url(#sglowA)"/>
    <circle cx="90" cy="400" r="190" fill="url(#sglowB)"/>

    <circle cx="44" cy="34" r="4" fill="#34d399"/>
    <text x="56" y="39" class="mono" font-size="13" fill="#7dd3fc" letter-spacing="2.5">GITHUB SNAPSHOT · @${USERNAME}</text>
    <text x="860" y="39" text-anchor="end" class="mono" font-size="11" fill="#64748b" letter-spacing="1">AUTO-GENERATED</text>
    <line x1="40" y1="54" x2="860" y2="54" stroke="#38bdf8" stroke-opacity="0.16"/>

${kpiTiles}

    <text x="40" y="182" class="mono" font-size="11" fill="#7c93b8" letter-spacing="2">TOP LANGUAGES</text>
    <circle cx="150" cy="284" r="62" fill="none" stroke="#ffffff" stroke-opacity="0.07" stroke-width="24"/>
${donutSegs.join("")}
    <text x="150" y="278" text-anchor="middle" class="sans" font-size="12" fill="#cbd5e1">${esc(topLangs[0]?.name || "No data")}</text>
    <text x="150" y="303" text-anchor="middle" class="sans" font-size="22" font-weight="800" fill="url(#sNum)">${topLangs[0] ? topLangs[0].pct.toFixed(1) + "%" : "—"}</text>
${legendRows}

    <text x="510" y="182" class="mono" font-size="11" fill="#7c93b8" letter-spacing="2">CONTRIBUTIONS BY MONTH</text>
${barsSvg}
  </g>
  <rect x="0.5" y="0.5" width="899" height="391" rx="18" fill="none" stroke="#38bdf8" stroke-opacity="0.20"/>
</svg>
`;

// ---------------------------------------------------------------------------
// assets/contributions.svg — 12-month contribution heatmap, totals and streaks
// ---------------------------------------------------------------------------
let heatSvg = "";
let monthLabelsSvg = "";
let weekdayLabelsSvg = "";
const heatX = 64;
const heatY = 132;
const heatPitch = 14;
if (calendar) {
  const cells = [];
  const monthCols = [];
  weeks.forEach((week, col) => {
    const firstDay = week.find((day) => day.weekday === 0) || week[0];
    if (firstDay) {
      const month = Number(firstDay.date.slice(5, 7)) - 1;
      if (!monthCols.length) {
        monthCols.push({ col, month });
      } else if (month !== monthCols[monthCols.length - 1].month) {
        if (col - monthCols[monthCols.length - 1].col >= 3) monthCols.push({ col, month });
        else monthCols[monthCols.length - 1] = { col, month };
      }
    }
    for (const day of week) {
      if (day.date > todayStr) continue;
      const count = day.contributionCount;
      let level = 0;
      if (count > 0) {
        level = count >= maxDay * 0.75 ? 4 : count >= maxDay * 0.5 ? 3 : count >= maxDay * 0.25 ? 2 : 1;
      }
      const x = heatX + col * heatPitch;
      const y = heatY + day.weekday * heatPitch;
      cells.push(`<rect x="${x}" y="${y}" width="11" height="11" rx="2.5" fill="${HEAT_COLORS[level]}"/>`);
    }
  });
  heatSvg = cells.join("");
  monthLabelsSvg = monthCols
    .map(({ col, month }) => `<text x="${heatX + col * heatPitch}" y="122" class="mono" font-size="10" fill="#7c93b8">${MONTHS[month]}</text>`)
    .join("");
  weekdayLabelsSvg = [[1, "Mon"], [3, "Wed"], [5, "Fri"]]
    .map(([row, name]) => `<text x="42" y="${heatY + row * heatPitch + 9}" class="mono" font-size="10" fill="#7c93b8">${name}</text>`)
    .join("");
}

if (!calendar) {
  console.error("Contribution calendar unavailable. Set GITHUB_TOKEN and retry; existing charts were not overwritten.");
  process.exit(1);
}

const chips = [
  { value: totalContrib === null ? "—" : fmt(totalContrib), label: "TOTAL CONTRIBUTIONS", width: 212 },
  { value: fmt(currentStreak), label: "CURRENT STREAK", width: 186 },
  { value: fmt(longestStreak), label: "LONGEST STREAK", width: 186 },
];
let chipX = 40;
const chipSvg = chips
  .map((chip) => {
    const x = chipX;
    chipX += chip.width + 12;
    const labelX = x + 16 + chip.value.length * 9 + 8;
    return `<rect x="${x}" y="66" width="${chip.width}" height="30" rx="15" fill="#ffffff" fill-opacity="0.05" stroke="#7dd3fc" stroke-opacity="0.30"/><text x="${x + 16}" y="86" class="sans" font-size="15" font-weight="800" fill="#7dd3fc">${chip.value}</text><text x="${labelX}" y="86" class="mono" font-size="10" fill="#94a3b8" letter-spacing="1.2">${chip.label}</text>`;
  })
  .join("");
const heatLegend = [0, 1, 2, 3, 4]
  .map((level, i) => `<rect x="${744 + i * 15}" y="75" width="11" height="11" rx="2.5" fill="${HEAT_COLORS[level]}"/>`)
  .join("");

const contribSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="252" viewBox="0 0 900 252" role="img" aria-labelledby="contribTitle contribDesc">
  <title id="contribTitle">${USERNAME} contribution calendar</title>
  <desc id="contribDesc">Last 12 months of GitHub contributions. ${totalContrib === null ? "Contribution data unavailable." : totalContrib + " total contributions, " + currentStreak + " day current streak, " + longestStreak + " day longest streak."}</desc>
  <defs>
    <linearGradient id="cbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#050b18"/>
      <stop offset="0.55" stop-color="#0a1a36"/>
      <stop offset="1" stop-color="#0a2743"/>
    </linearGradient>
    <radialGradient id="cglowA" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#38bdf8" stop-opacity="0.30"/>
      <stop offset="1" stop-color="#38bdf8" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="cglowB" cx="50%" cy="50%" r="50%">
      <stop offset="0" stop-color="#8b5cf6" stop-opacity="0.28"/>
      <stop offset="1" stop-color="#8b5cf6" stop-opacity="0"/>
    </radialGradient>
    <pattern id="cgrid" width="36" height="36" patternUnits="userSpaceOnUse">
      <path d="M 36 0 L 0 0 0 36" fill="none" stroke="#93c5fd" stroke-opacity="0.05" stroke-width="1"/>
    </pattern>
    <clipPath id="ccard"><rect width="900" height="252" rx="18"/></clipPath>
    <style>
      ${monoClass}
      ${sansClass}
    </style>
  </defs>
  <g clip-path="url(#ccard)">
    <rect width="900" height="252" fill="url(#cbg)"/>
    <rect width="900" height="252" fill="url(#cgrid)"/>
    <circle cx="820" cy="10" r="190" fill="url(#cglowA)"/>
    <circle cx="90" cy="260" r="170" fill="url(#cglowB)"/>

    <circle cx="44" cy="34" r="4" fill="#34d399"/>
    <text x="56" y="39" class="mono" font-size="13" fill="#7dd3fc" letter-spacing="2.2">CONTRIBUTION CALENDAR · LAST 12 MONTHS</text>
    <text x="860" y="39" text-anchor="end" class="mono" font-size="11" fill="#64748b" letter-spacing="1">AUTO-GENERATED</text>
    <line x1="40" y1="54" x2="860" y2="54" stroke="#38bdf8" stroke-opacity="0.16"/>

${chipSvg}
    <text x="700" y="86" text-anchor="end" class="mono" font-size="10" fill="#7c93b8">LESS</text>
${heatLegend}
    <text x="824" y="86" class="mono" font-size="10" fill="#7c93b8">MORE</text>

${monthLabelsSvg}
${weekdayLabelsSvg}
${heatSvg}
  </g>
  <rect x="0.5" y="0.5" width="899" height="251" rx="18" fill="none" stroke="#38bdf8" stroke-opacity="0.20"/>
</svg>
`;

const assetsDir = resolve(ROOT, "assets");
await mkdir(assetsDir, { recursive: true });
await writeFile(resolve(assetsDir, "stats.svg"), statsSvg, "utf8");
await writeFile(resolve(assetsDir, "contributions.svg"), contribSvg, "utf8");
console.log("Wrote assets/stats.svg and assets/contributions.svg");
console.log(`  public repos: ${user.public_repos}, stars: ${stars}, followers: ${user.followers}, contributions: ${totalContrib ?? "unavailable"}`);
console.log(`  languages: ${summary}`);
if (calendar) {
  console.log(`  streaks: current ${currentStreak}, longest ${longestStreak}`);
  console.log(`  monthly: ${monthly.map((m) => `${m.label} ${m.value}`).join(", ")}`);
}
