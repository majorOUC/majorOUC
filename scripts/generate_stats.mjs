#!/usr/bin/env node
/**
 * Generate assets/stats.svg for the majorOUC GitHub profile README.
 * Uses only the GitHub REST API and the built-in fetch in Node 18+.
 *
 * Usage: node scripts/generate_stats.mjs
 * Optional: set GITHUB_TOKEN to raise the API rate limit.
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

const LABELS = { MyCoffeeBean: "Coffee Atlas" };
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

const [user, repos] = await Promise.all([
  api(`https://api.github.com/users/${USERNAME}`),
  api(`https://api.github.com/users/${USERNAME}/repos?per_page=100&sort=pushed`),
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

const recent = [...own]
  .sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at))
  .slice(0, 3);

const isoDate = (date) => new Date(date).toISOString().slice(0, 10);

const statItems = [
  { value: compact(user.public_repos), label: "PUBLIC REPOS" },
  { value: compact(stars), label: "TOTAL STARS" },
  { value: compact(user.followers), label: "FOLLOWERS" },
];

const statBlocks = statItems
  .map(
    (item, i) => `
    <text x="${40 + i * 160}" y="140" class="sans" font-size="48" font-weight="800" fill="url(#numGrad)">${esc(item.value)}</text>
    <text x="${40 + i * 160}" y="166" class="mono" font-size="11" fill="#7c93b8" letter-spacing="2">${item.label}</text>`
  )
  .join("");

const maxPct = topLangs.length ? topLangs[0].pct : 1;
const langRows = topLangs
  .map((lang, i) => {
    const y = 110 + i * 24;
    const width = Math.max(6, Math.round((180 * lang.pct) / maxPct));
    const color = LANG_COLORS[lang.name] || "#64748b";
    return `
    <text x="510" y="${y + 4}" class="mono" font-size="13" fill="#cbd5e1">${esc(lang.name)}</text>
    <rect x="612" y="${y - 5}" width="180" height="8" rx="4" fill="#ffffff" fill-opacity="0.08"/>
    <rect x="612" y="${y - 5}" width="${width}" height="8" rx="4" fill="${color}"/>
    <text x="860" y="${y + 4}" text-anchor="end" class="mono" font-size="12" fill="#94a3b8">${lang.pct.toFixed(1)}%</text>`;
  })
  .join("");

const recentBlocks = recent
  .map((repo, i) => {
    const x = 40 + i * 290;
    const name = LABELS[repo.name] || repo.name;
    const meta = `${repo.language || "Code"} · updated ${isoDate(repo.pushed_at)}`;
    return `
    <text x="${x}" y="250" class="sans" font-size="15" font-weight="600" fill="#e2e8f0">${esc(name)}</text>
    <text x="${x}" y="268" class="mono" font-size="11" fill="#7c93b8">${esc(meta)}</text>`;
  })
  .join("");

const summary = topLangs.map((lang) => `${lang.name} ${lang.pct.toFixed(1)}%`).join(", ") || "none yet";

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="292" viewBox="0 0 900 292" role="img" aria-labelledby="statsTitle statsDesc">
  <title id="statsTitle">${USERNAME} GitHub stats</title>
  <desc id="statsDesc">${user.public_repos} public repositories, ${stars} stars, ${user.followers} followers. Top languages: ${summary}.</desc>
  <defs>
    <linearGradient id="sbg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#050b18"/>
      <stop offset="0.55" stop-color="#0a1a36"/>
      <stop offset="1" stop-color="#0a2743"/>
    </linearGradient>
    <linearGradient id="numGrad" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="#67e8f9"/>
      <stop offset="0.55" stop-color="#93c5fd"/>
      <stop offset="1" stop-color="#c4b5fd"/>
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
    <clipPath id="scard"><rect width="900" height="292" rx="18"/></clipPath>
    <style>
      .mono { font-family: "JetBrains Mono", "Fira Code", "Cascadia Code", Consolas, "Liberation Mono", monospace; }
      .sans { font-family: "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif; }
    </style>
  </defs>
  <g clip-path="url(#scard)">
    <rect width="900" height="292" fill="url(#sbg)"/>
    <rect width="900" height="292" fill="url(#sgrid)"/>
    <circle cx="820" cy="10" r="200" fill="url(#sglowA)"/>
    <circle cx="90" cy="300" r="180" fill="url(#sglowB)"/>

    <circle cx="44" cy="34" r="4" fill="#34d399"/>
    <text x="56" y="39" class="mono" font-size="13" fill="#7dd3fc" letter-spacing="2.5">GITHUB SNAPSHOT · @${USERNAME}</text>
    <text x="860" y="39" text-anchor="end" class="mono" font-size="11" fill="#64748b" letter-spacing="1">AUTO-GENERATED</text>
    <line x1="40" y1="54" x2="860" y2="54" stroke="#38bdf8" stroke-opacity="0.16"/>

${statBlocks}

    <text x="510" y="84" class="mono" font-size="11" fill="#7c93b8" letter-spacing="2">TOP LANGUAGES</text>
${langRows}

    <line x1="40" y1="198" x2="860" y2="198" stroke="#38bdf8" stroke-opacity="0.16"/>

    <text x="40" y="222" class="mono" font-size="11" fill="#7c93b8" letter-spacing="2">RECENTLY ACTIVE</text>
${recentBlocks}
  </g>
  <rect x="0.5" y="0.5" width="899" height="291" rx="18" fill="none" stroke="#38bdf8" stroke-opacity="0.20"/>
</svg>
`;

await mkdir(resolve(ROOT, "assets"), { recursive: true });
await writeFile(resolve(ROOT, "assets", "stats.svg"), svg, "utf8");
console.log(
  `Wrote assets/stats.svg — repos: ${user.public_repos}, stars: ${stars}, followers: ${user.followers}, languages: ${summary}`
);
