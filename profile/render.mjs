import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(await readFile(path.join(root, "profile", "config.json"), "utf8"));
const data = JSON.parse(await readFile(path.join(root, "profile", "data.json"), "utf8"));
const number = new Intl.NumberFormat("en");
const escapeXml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&apos;"
})[char]);
const fmt = (value) => value === null || value === undefined || !Number.isFinite(Number(value)) ? "N/A" : number.format(value);
const rootUrl = "https://github.com/" + encodeURIComponent(config.githubUsername);

function wrapped(value, maxLength, maxLines) {
  const words = String(value || "").split(/\s+/);
  const lines = [];
  let current = "";
  for (const word of words) {
    const next = current ? current + " " + word : word;
    if (next.length > maxLength && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    const last = lines[maxLines - 1];
    lines[maxLines - 1] = last.slice(0, Math.max(0, maxLength - 1)).trimEnd() + "…";
  }
  return lines;
}

function card(x, y, width, label, value, note) {
  return [
    "<g>",
    "<rect x=\"" + x + "\" y=\"" + y + "\" width=\"" + width + "\" height=\"88\" rx=\"10\" fill=\"#07182a\" stroke=\"#164a70\"/>",
    "<rect x=\"" + (x + 14) + "\" y=\"" + (y + 16) + "\" width=\"5\" height=\"5\" fill=\"#32d8ff\"/>",
    "<text x=\"" + (x + 29) + "\" y=\"" + (y + 23) + "\" class=\"label\">" + escapeXml(label) + "</text>",
    "<text x=\"" + (x + 15) + "\" y=\"" + (y + 57) + "\" class=\"value\">" + escapeXml(value) + "</text>",
    "<text x=\"" + (x + 15) + "\" y=\"" + (y + 76) + "\" class=\"note\">" + escapeXml(note || "") + "</text>",
    "</g>"
  ].join("");
}

function languageSection() {
  const y = 435;
  const languages = data.languages?.available ? data.languages.items : [];
  const top = languages.slice(0, 5);
  const remainderBytes = languages.slice(5).reduce((sum, item) => sum + Number(item.bytes || 0), 0);
  const remainder = data.languages?.totalBytes
    ? Math.round((remainderBytes / data.languages.totalBytes) * 1000) / 10
    : 0;
  if (remainder > 0.05) top.push({ name: "Other", percent: remainder });
  const colors = ["#20cfff", "#168de1", "#44e0b8", "#796cff", "#f1b64a", "#37526e"];
  let output = [
    "<rect x=\"36\" y=\"" + y + "\" width=\"1128\" height=\"86\" rx=\"10\" fill=\"#07182a\" stroke=\"#164a70\"/>",
    "<text x=\"54\" y=\"" + (y + 24) + "\" class=\"section\">LANGUAGE SHARE</text>",
    "<text x=\"1145\" y=\"" + (y + 24) + "\" class=\"small\" text-anchor=\"end\">" +
      (data.languages?.available ? "Aggregated language bytes · " + fmt(data.languages.repositoryCount) + " public non-fork repos" : "N/A") +
      "</text>"
  ];
  if (!data.languages?.available || top.length === 0) {
    output.push("<text x=\"54\" y=\"" + (y + 58) + "\" class=\"body\">N/A · GitHub language data is unavailable for this refresh.</text>");
    return output.join("");
  }
  let barX = 54;
  const barWidth = 1090;
  for (let index = 0; index < top.length; index += 1) {
    const item = top[index];
    const width = index === top.length - 1 ? Math.max(0, 1144 - barX) : (barWidth * item.percent) / 100;
    output.push("<rect x=\"" + barX.toFixed(1) + "\" y=\"" + (y + 36) + "\" width=\"" + Math.max(1, width).toFixed(1) + "\" height=\"10\" rx=\"3\" fill=\"" + colors[Math.min(index, colors.length - 1)] + "\"/>");
    const label = item.name + " " + item.percent.toFixed(1) + "%";
    const labelX = 54 + (1090 * index) / top.length;
    output.push("<text x=\"" + labelX.toFixed(1) + "\" y=\"" + (y + 68) + "\" class=\"small\">" + escapeXml(label) + "</text>");
    barX += width;
  }
  return output.join("");
}

function calendarSection() {
  const days = data.contributions?.days;
  const baseY = 551;
  const output = [
    "<rect x=\"36\" y=\"" + baseY + "\" width=\"1128\" height=\"156\" rx=\"10\" fill=\"#07182a\" stroke=\"#164a70\"/>",
    "<text x=\"54\" y=\"" + (baseY + 25) + "\" class=\"section\">CONTRIBUTION CALENDAR</text>",
    "<text x=\"1145\" y=\"" + (baseY + 25) + "\" class=\"small\" text-anchor=\"end\">" +
      escapeXml(data.period.start + " — " + data.period.end + " · " + fmt(data.contributions.total) + " total contributions") +
      "</text>"
  ];
  if (!Array.isArray(days) || days.length === 0) {
    output.push("<text x=\"54\" y=\"" + (baseY + 76) + "\" class=\"body\">N/A · GitHub contribution calendar data is unavailable.</text>");
    return output.join("");
  }
  const start = new Date(data.period.start + "T00:00:00Z");
  const offset = start.getUTCDay();
  const colors = ["#102238", "#0d5274", "#087eaa", "#12b8e2", "#52e1ff"];
  for (let index = 0; index < days.length; index += 1) {
    const day = days[index];
    const dayDate = new Date(day.date + "T00:00:00Z");
    const column = Math.floor((index + offset) / 7);
    const row = dayDate.getUTCDay();
    const count = day.count === null || day.count === undefined ? null : Number(day.count) || 0;
    const level = count === null ? 0 : count === 0 ? 0 : count < 3 ? 1 : count < 6 ? 2 : count < 10 ? 3 : 4;
    const x = 56 + column * 13.8;
    const y = baseY + 43 + row * 13.2;
    const color = count === null ? "#35404d" : colors[level];
    const title = count === null ? day.date + ": data unavailable" : day.date + ": " + count + (count === 1 ? " contribution" : " contributions");
    output.push("<rect x=\"" + x.toFixed(1) + "\" y=\"" + y.toFixed(1) + "\" width=\"9\" height=\"9\" rx=\"2\" fill=\"" + color + "\"><title>" + escapeXml(title) + "</title></rect>");
  }
  output.push("<text x=\"56\" y=\"" + (baseY + 145) + "\" class=\"tiny\">Daily public profile contributions · current streak counts today when active, otherwise through yesterday</text>");
  return output.join("");
}

function projectSection() {
  const top = 730;
  const width = 270;
  const gap = 16;
  const output = ["<text x=\"38\" y=\"718\" class=\"section\">FEATURED PROJECTS</text>"];
  for (let index = 0; index < config.projects.length; index += 1) {
    const configured = config.projects[index];
    const project = data.projects.find((item) => item.repo.toLowerCase() === configured.repo.toLowerCase()) || configured;
    const x = 36 + index * (width + gap);
    const link = typeof project.url === "string" && project.url.startsWith("https://github.com/") ? project.url : rootUrl;
    output.push("<a href=\"" + escapeXml(link) + "\">");
    output.push("<rect x=\"" + x + "\" y=\"" + top + "\" width=\"" + width + "\" height=\"136\" rx=\"10\" fill=\"#07182a\" stroke=\"#164a70\"/>");
    output.push("<text x=\"" + (x + 15) + "\" y=\"" + (top + 27) + "\" class=\"project\">" + escapeXml(configured.name) + "</text>");
    const lines = wrapped(configured.description, 35, 3);
    for (let line = 0; line < lines.length; line += 1) {
      output.push("<text x=\"" + (x + 15) + "\" y=\"" + (top + 54 + line * 18) + "\" class=\"small\">" + escapeXml(lines[line]) + "</text>");
    }
    output.push("<text x=\"" + (x + 15) + "\" y=\"" + (top + 128) + "\" class=\"tiny\">★ " +
      escapeXml(project.available === false ? "N/A" : fmt(project.stars)) + "  ·  forks " +
      escapeXml(project.available === false ? "N/A" : fmt(project.forks)) + "</text>");
    output.push("</a>");
  }
  return output.join("");
}

const contribution = data.contributions || {};
const longestNote = contribution.longestStart && contribution.longestEnd
  ? contribution.longestStart + " — " + contribution.longestEnd
  : "longest run in displayed window";
const rowOne = [
  card(36, 192, 178, "PUBLIC REPOSITORIES", fmt(data.profile?.publicRepositories), "owned public repos"),
  card(226, 192, 178, "PUBLIC REPO STARS", fmt(data.repositoryTotals?.stars), "across public repos"),
  card(416, 192, 178, "PUBLIC REPO FORKS", fmt(data.repositoryTotals?.forks), "across public repos"),
  card(606, 192, 178, "FOLLOWERS", fmt(data.profile?.followers), "GitHub profile"),
  card(796, 192, 178, "12-MONTH CONTRIBUTIONS", fmt(contribution.total), "rolling window"),
  card(986, 192, 178, "CURRENT STREAK", contribution.currentStreak === null ? "N/A" : fmt(contribution.currentStreak) + " days", "today / yesterday")
].join("");
const rowTwo = [
  card(36, 294, 270, "12-MONTH COMMITS", fmt(contribution.commits), "contribution calendar"),
  card(322, 294, 270, "12-MONTH PULL REQUESTS", fmt(contribution.pullRequests), "contribution calendar"),
  card(608, 294, 270, "12-MONTH ISSUES", fmt(contribution.issues), "contribution calendar"),
  card(894, 294, 270, "LONGEST STREAK", contribution.longestStreak === null ? "N/A" : fmt(contribution.longestStreak) + " days", longestNote)
].join("");

const svg = [
  "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
  "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"1200\" height=\"900\" viewBox=\"0 0 1200 900\" role=\"img\" aria-labelledby=\"title desc\">",
  "<title id=\"title\">Vishnu A — electric-blue GitHub profile dashboard</title>",
  "<desc id=\"desc\">A pixel-grid dashboard showing current GitHub repository totals, a rolling 12-month contribution calendar, language shares by repository bytes and four featured repositories. Experience and certifications are listed as accessible Markdown in the README.</desc>",
  "<defs>",
  "<linearGradient id=\"background\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"1\"><stop stop-color=\"#030913\"/><stop offset=\".55\" stop-color=\"#071b32\"/><stop offset=\"1\" stop-color=\"#04111f\"/></linearGradient>",
  "<linearGradient id=\"accent\" x1=\"0\" y1=\"0\" x2=\"1\" y2=\"0\"><stop stop-color=\"#087fbd\"/><stop offset=\".52\" stop-color=\"#42dcff\"/><stop offset=\"1\" stop-color=\"#087fbd\"/></linearGradient>",
  "<pattern id=\"grid\" width=\"12\" height=\"12\" patternUnits=\"userSpaceOnUse\"><path d=\"M12 0H0V12\" fill=\"none\" stroke=\"#16456a\" stroke-width=\".6\" opacity=\".55\"/></pattern>",
  "<style>.label{font:600 10px monospace;letter-spacing:1.1px;fill:#91b6ce}.value{font:800 25px monospace;fill:#e6f8ff}.note{font:11px monospace;fill:#7899b2}.small{font:11px monospace;fill:#b2cfe2}.tiny{font:10px monospace;fill:#7899b2}.section{font:700 12px monospace;letter-spacing:2px;fill:#45dfff}.project{font:700 15px monospace;fill:#e6f8ff}.body{font:13px monospace;fill:#b2cfe2}a{cursor:pointer}a:hover rect{stroke:#42dcff;stroke-width:1.5}</style>",
  "</defs>",
  "<rect width=\"1200\" height=\"900\" rx=\"18\" fill=\"url(#background)\"/>",
  "<rect x=\"1\" y=\"1\" width=\"1198\" height=\"898\" rx=\"17\" fill=\"url(#grid)\" stroke=\"#087fbd\" stroke-width=\"2\"/>",
  "<path d=\"M18 55V18H55M1145 18h37v37M18 845v37h37M1145 882h37v-37\" fill=\"none\" stroke=\"#32d8ff\" stroke-width=\"3\"/>",
  "<text x=\"38\" y=\"56\" class=\"section\">VISHNU A  /  PROFILE SYSTEMS</text>",
  "<text x=\"38\" y=\"101\" fill=\"url(#accent)\" font-family=\"monospace\" font-size=\"29\" font-weight=\"900\" letter-spacing=\"1\">" + escapeXml(config.headline) + "</text>",
  "<text x=\"40\" y=\"128\" class=\"body\">" + escapeXml(config.tagline) + "</text>",
  "<text x=\"40\" y=\"158\" class=\"small\">" + escapeXml(config.education) + "</text>",
  "<rect x=\"949\" y=\"43\" width=\"210\" height=\"39\" rx=\"7\" fill=\"#07182a\" stroke=\"#164a70\"/>",
  "<circle cx=\"968\" cy=\"62\" r=\"4\" fill=\"#38ddff\"/>",
  "<text x=\"982\" y=\"66\" class=\"small\">LIVE GITHUB DATA</text>",
  rowOne,
  rowTwo,
  languageSection(),
  calendarSection(),
  projectSection(),
  "<text x=\"38\" y=\"879\" class=\"tiny\">Source: GitHub public profile and repository APIs · refreshed " + escapeXml(data.fetchedAt ? data.fetchedAt.slice(0, 10) : "N/A") + " · no lifetime contribution total shown</text>",
  "</svg>"
].join("");

const output = path.join(root, "assets", "dashboard.svg");
await mkdir(path.dirname(output), { recursive: true });
await writeFile(output, svg + "\n", "utf8");
console.log("Wrote " + path.relative(root, output) + ".");
