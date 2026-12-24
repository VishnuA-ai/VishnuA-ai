import { mkdir, writeFile, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const config = JSON.parse(await readFile(path.join(root, "profile", "config.json"), "utf8"));
const username = config.githubUsername;
const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || "";
const headers = {
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "profile-dashboard-fetch"
};
if (token) headers.Authorization = "Bearer " + token;

async function request(url, options = {}, attempts = 3) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const response = await fetch(url, {
        ...options,
        headers: { ...headers, ...(options.headers || {}) }
      });
      if (response.ok) return response;
      const body = await response.text();
      const retryable = response.status === 429 || response.status >= 500;
      lastError = new Error("GitHub returned " + response.status + " for " + url + ": " + body.slice(0, 240));
      if (!retryable || attempt === attempts - 1) throw lastError;
      const retryAfter = Number(response.headers.get("retry-after") || 0);
      await new Promise((resolve) => setTimeout(resolve, Math.max(retryAfter * 1000, 500 * (attempt + 1))));
    } catch (error) {
      lastError = error;
      if (attempt === attempts - 1) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastError || new Error("Request failed.");
}

async function getJson(url) {
  const response = await request(url);
  return response.json();
}

async function getProfileAndRepositories() {
  const profile = await getJson("https://api.github.com/users/" + encodeURIComponent(username));
  const repositories = [];
  for (let page = 1; page <= 10; page += 1) {
    const url = "https://api.github.com/users/" + encodeURIComponent(username) +
      "/repos?type=owner&per_page=100&sort=full_name&page=" + page;
    const batch = await getJson(url);
    repositories.push(...batch.filter((repo) => !repo.private && repo.owner?.login?.toLowerCase() === username.toLowerCase()));
    if (batch.length < 100) break;
  }
  return { profile, repositories };
}

async function mapLimit(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        results[index] = { ok: true, value: await mapper(items[index], index) };
      } catch (error) {
        results[index] = { ok: false, error: String(error) };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function integerOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function dateRange() {
  const endDate = isoDate(new Date());
  const end = new Date(endDate + "T00:00:00Z");
  const start = new Date(end.getTime() - 364 * 24 * 60 * 60 * 1000);
  return { startDate: isoDate(start), endDate };
}

function calendarFromGraphql(calendar, startDate, endDate) {
  const byDate = new Map();
  for (const week of calendar?.weeks || []) {
    for (const day of week.contributionDays || []) {
      if (day.date >= startDate && day.date <= endDate) {
        byDate.set(day.date, Number(day.contributionCount) || 0);
      }
    }
  }
  if (byDate.size < 300) return null;
  const days = [];
  const start = new Date(startDate + "T00:00:00Z");
  const end = new Date(endDate + "T00:00:00Z");
  for (let cursor = start; cursor <= end; cursor = new Date(cursor.getTime() + 86400000)) {
    const date = isoDate(cursor);
    days.push({ date, count: byDate.get(date) || 0 });
  }
  return days;
}

async function fetchGraphqlCalendar(startDate, endDate) {
  if (!token) throw new Error("No GitHub token was provided.");
  const query = "query ProfileContributions($login: String!, $from: DateTime!, $to: DateTime!) {" +
    " user(login: $login) { contributionsCollection(from: $from, to: $to) {" +
    " totalCommitContributions totalIssueContributions totalPullRequestContributions" +
    " restrictedContributionsCount contributionCalendar {" +
    " totalContributions weeks { contributionDays { date contributionCount } }" +
    " } } } }";
  const response = await request("https://api.github.com/graphql", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      query,
      variables: {
        login: username,
        from: startDate + "T00:00:00Z",
        to: endDate + "T23:59:59Z"
      }
    })
  });
  const payload = await response.json();
  if (payload.errors?.length) throw new Error(payload.errors.map((item) => item.message).join("; "));
  const collection = payload.data?.user?.contributionsCollection;
  if (!collection) throw new Error("GitHub did not return contribution calendar data.");
  const days = calendarFromGraphql(collection.contributionCalendar, startDate, endDate);
  if (!days) throw new Error("GitHub returned an incomplete contribution calendar.");
  return {
    days,
    commits: integerOrNull(collection.totalCommitContributions),
    issues: integerOrNull(collection.totalIssueContributions),
    pullRequests: integerOrNull(collection.totalPullRequestContributions),
    source: "GitHub GraphQL contribution calendar"
  };
}

function attribute(tag, name) {
  const match = tag.match(new RegExp("(?:^|\\s)" + name + "=(?:\"([^\"]*)\"|'([^']*)')", "i"));
  return match ? (match[1] ?? match[2] ?? "") : null;
}

async function fetchPublicCalendar(startDate, endDate, accountCreatedAt) {
  const url = "https://github.com/users/" + encodeURIComponent(username) +
    "/contributions?from=" + startDate + "&to=" + endDate;
  const response = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 profile-dashboard-fetch", Accept: "text/html" }
  });
  if (!response.ok) throw new Error("Public contribution calendar returned " + response.status + ".");
  const html = await response.text();
  const tooltipCounts = new Map();
  for (const match of html.matchAll(/<tool-tip\b[^>]*>[\s\S]*?<\/tool-tip>/gi)) {
    const openingTag = match[0].match(/^<tool-tip\b[^>]*>/i)?.[0] || "";
    const id = attribute(openingTag, "for");
    if (!id) continue;
    const label = match[0].replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
    const countMatch = label.match(/(\d+)\s+contributions?/i);
    if (countMatch) tooltipCounts.set(id, Number(countMatch[1]));
    else if (/no contributions/i.test(label)) tooltipCounts.set(id, 0);
  }
  const byDate = new Map();
  for (const match of html.matchAll(/<(?:rect|td)\b[^>]*>/gi)) {
    const tag = match[0];
    const date = attribute(tag, "data-date");
    if (!date || date < startDate || date > endDate) continue;
    let count = attribute(tag, "data-count");
    if (count === null) {
      const label = attribute(tag, "aria-label") || "";
      const countMatch = label.match(/(\d+)\s+contribution/i);
      if (countMatch) count = countMatch[1];
      else if (/no contributions/i.test(label)) count = "0";
      else {
        const tooltipCount = tooltipCounts.get(attribute(tag, "id"));
        if (tooltipCount !== undefined) count = String(tooltipCount);
      }
    }
    if (count !== null) byDate.set(date, Number(count) || 0);
  }
  if (byDate.size < 300) throw new Error("Could not read enough contribution days from GitHub's public calendar.");
  const days = [];
  const start = new Date(startDate + "T00:00:00Z");
  const end = new Date(endDate + "T00:00:00Z");
  const createdDate = accountCreatedAt ? isoDate(new Date(accountCreatedAt)) : null;
  for (let cursor = start; cursor <= end; cursor = new Date(cursor.getTime() + 86400000)) {
    const date = isoDate(cursor);
    if (byDate.has(date)) days.push({ date, count: byDate.get(date) });
    else if (createdDate && date < createdDate) days.push({ date, count: 0 });
    else days.push({ date, count: null });
  }
  return { days, commits: null, issues: null, pullRequests: null, source: "GitHub public contribution calendar" };
}

function summarizeStreak(days, endDate) {
  if (!Array.isArray(days) || days.length === 0) {
    return { current: null, longest: null, longestStart: null, longestEnd: null };
  }
  if (days.some((day) => day.count === null || day.count === undefined)) {
    return { current: null, longest: null, longestStart: null, longestEnd: null };
  }
  let current = 0;
  let currentIndex = days.length - 1;
  if (days[currentIndex]?.date === endDate && days[currentIndex].count === 0) currentIndex -= 1;
  if (currentIndex >= 0 && days[currentIndex].count > 0) {
    for (let index = currentIndex; index >= 0 && days[index].count > 0; index -= 1) current += 1;
  }
  let longest = 0;
  let longestStart = null;
  let longestEnd = null;
  let run = 0;
  let runStart = null;
  for (const day of days) {
    if (day.count > 0) {
      if (run === 0) runStart = day.date;
      run += 1;
      if (run > longest) {
        longest = run;
        longestStart = runStart;
        longestEnd = day.date;
      }
    } else {
      run = 0;
      runStart = null;
    }
  }
  return { current, longest, longestStart, longestEnd };
}

async function fetchLanguages(repositories) {
  const ownedNonForks = repositories.filter((repo) => !repo.fork);
  const results = await mapLimit(ownedNonForks, 3, async (repo) => {
    const url = "https://api.github.com/repos/" + repo.full_name + "/languages";
    return getJson(url);
  });
  const failures = results.filter((result) => !result?.ok);
  if (failures.length > 0) {
    return {
      available: false,
      reason: failures.length + " of " + results.length + " repository language responses were unavailable: " + failures[0].error,
      items: []
    };
  }
  const totals = new Map();
  for (const result of results) {
    for (const [language, bytes] of Object.entries(result.value || {})) {
      totals.set(language, (totals.get(language) || 0) + Number(bytes || 0));
    }
  }
  const entries = Array.from(totals, ([name, bytes]) => ({ name, bytes }))
    .filter((item) => item.bytes > 0)
    .sort((a, b) => b.bytes - a.bytes);
  const totalBytes = entries.reduce((sum, item) => sum + item.bytes, 0);
  if (totalBytes === 0) return { available: false, reason: "No language byte data was returned.", items: [] };
  return {
    available: true,
    totalBytes,
    repositoryCount: ownedNonForks.length,
    items: entries.map((item) => ({ ...item, percent: Math.round((item.bytes / totalBytes) * 1000) / 10 }))
  };
}

async function main() {
  const { startDate, endDate } = dateRange();
  const outputPath = path.join(root, "profile", "data.json");
  let profile = null;
  let repositories = [];
  let repositoryDataAvailable = false;
  try {
    const result = await getProfileAndRepositories();
    profile = result.profile;
    repositories = result.repositories;
    repositoryDataAvailable = true;
  } catch (error) {
    console.error("Repository data unavailable:", String(error));
  }

  let contributionData = null;
  let contributionError = null;
  try {
    contributionData = await fetchGraphqlCalendar(startDate, endDate);
  } catch (error) {
    contributionError = String(error);
    try {
      contributionData = await fetchPublicCalendar(startDate, endDate, profile?.created_at);
    } catch (fallbackError) {
      contributionError += " Public calendar fallback: " + String(fallbackError);
    }
  }

  const languages = repositoryDataAvailable
    ? await fetchLanguages(repositories)
    : { available: false, reason: "Repository data was unavailable.", items: [] };
  const days = contributionData?.days || null;
  const streak = summarizeStreak(days, endDate);
  const projectData = config.projects.map((project) => {
    const repo = repositories.find((item) => item.name.toLowerCase() === project.repo.toLowerCase());
    if (!repo) {
      return { ...project, url: "https://github.com/" + username + "/" + encodeURIComponent(project.repo), available: false };
    }
    return {
      ...project,
      url: repo.html_url,
      stars: integerOrNull(repo.stargazers_count),
      forks: integerOrNull(repo.forks_count),
      available: true
    };
  });
  const stars = repositories.map((repo) => integerOrNull(repo.stargazers_count));
  const forks = repositories.map((repo) => integerOrNull(repo.forks_count));
  const starsComplete = repositoryDataAvailable && stars.every((value) => value !== null);
  const forksComplete = repositoryDataAvailable && forks.every((value) => value !== null);
  const data = {
    fetchedAt: new Date().toISOString(),
    username,
    period: { start: startDate, end: endDate, label: "rolling 12 months" },
    profile: {
      followers: integerOrNull(profile?.followers),
      publicRepositories: integerOrNull(profile?.public_repos)
    },
    repositoryTotals: {
      stars: starsComplete ? stars.reduce((sum, value) => sum + value, 0) : null,
      forks: forksComplete ? forks.reduce((sum, value) => sum + value, 0) : null
    },
    contributions: {
      total: days && days.every((day) => day.count !== null && day.count !== undefined)
        ? days.reduce((sum, day) => sum + day.count, 0)
        : null,
      commits: contributionData?.commits ?? null,
      issues: contributionData?.issues ?? null,
      pullRequests: contributionData?.pullRequests ?? null,
      currentStreak: streak.current,
      longestStreak: streak.longest,
      longestStart: streak.longestStart,
      longestEnd: streak.longestEnd,
      days,
      source: contributionData?.source || "unavailable",
      error: contributionData ? null : contributionError
    },
    languages,
    projects: projectData
  };
  await mkdir(path.dirname(outputPath), { recursive: true });
  await writeFile(outputPath, JSON.stringify(data, null, 2) + "\n", "utf8");
  console.log("Wrote " + path.relative(root, outputPath) + " from GitHub data.");
  if (contributionError && !contributionData) console.warn("Contribution data is N/A:", contributionError);
  if (!repositoryDataAvailable) console.warn("Repository totals and profile counts are N/A.");
  if (!languages.available) console.warn("Language percentages are N/A:", languages.reason);
}

await main();
