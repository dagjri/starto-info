// STARTO.INFO data updater.
// Fetches a few public official pages, extracts dated news items,
// merges new ones into ../data.json, and preserves existing data on failure.
// No external dependencies. Run: node scripts/update.mjs
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dataPath = path.join(root, "data.json");

// Public official sources only. No login-based pages.
const SOURCES = [
  {
    name: "starto.jp news list",
    url: "https://starto.jp/s/p/news/list?page=0",
    base: "https://starto.jp",
  },
  {
    name: "famikura-store",
    url: "https://famikura-store.jp/s/j/diary/shop_info/list?page=0&ct=products",
    base: "https://famikura-store.jp",
    category: "goods",
  },
  {
    name: "corporate.starto.jp",
    url: "https://corporate.starto.jp/s/e/news/list",
    base: "https://corporate.starto.jp",
    category: "info",
  },
];

// Goods first: a concert goods sale is goods, not a live announcement.
const CATEGORY_WORDS = [
  [/SHOP|グッズ|新写真|新商品|販売情報|販売決定/, "goods"],
  [/CONCERT|STAGE|EVENT|ライブ|公演|舞台/, "live"],
  [/RELEASE|発売|リリース|配信開始/, "release"],
  [/MEDIA|放送|出演|公開決定/, "appearance"],
  [/NEWS|INFORMATION|お知らせ|ご案内/, "info"],
];

function stripTags(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Remove emoji and pictographs so titles stay plain text.
function cleanTitle(text) {
  return text
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, "")
    .replace(/\s+/g, " ")
    .replace(/^NEW\s+/, "")
    .trim();
}

function normalizeUrl(url) {
  try {
    const u = new URL(url);
    u.searchParams.delete("ima");
    return u.toString();
  } catch {
    return url;
  }
}

function categoryFor(text, fallback) {
  for (const [pattern, category] of CATEGORY_WORDS) {
    if (pattern.test(text)) return category;
  }
  return fallback || "info";
}

// Extract dated items from anchor elements. Official list pages render
// each item as a link whose text contains a date (YYYY.MM.DD), an
// optional category word, and the title.
function parseAnchors(html, source) {
  const items = [];
  const anchorRe = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = anchorRe.exec(html)) !== null) {
    const href = match[1].replace(/&amp;/g, "&");
    const text = stripTags(match[2]);
    const dateMatch = text.match(/(20\d{2})[.\/](\d{1,2})[.\/](\d{1,2})/);
    if (!dateMatch) continue;
    const date =
      dateMatch[1] +
      "-" +
      dateMatch[2].padStart(2, "0") +
      "-" +
      dateMatch[3].padStart(2, "0");
    // News dates are never in the future. Future dates on the top page
    // are concert/stage run ranges, not news publication dates.
    const todayJst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    if (date > todayJst) continue;
    // Only recent items are news. Older list entries are backfill noise.
    const recentCutoff = new Date(Date.now() + 9 * 3600000 - 21 * 86400000)
      .toISOString().slice(0, 10);
    if (date < recentCutoff) continue;
    // Skip run-range anchors such as "2026.12.12 - 2027.01.12 CONCERT ...".
    if (/20\d{2}[.\/]\d{1,2}[.\/]\d{1,2}\s*-\s*20\d{2}[.\/]/.test(text)) continue;
    let title = text
      .replace(dateMatch[0], " ")
      .replace(/\b(CONCERT|STAGE|EVENT|RELEASE|SHOP|MEDIA|NEWS|INFORMATION)\b/g, " ")
      .replace(/商品情報|NEW/, " ");
    title = cleanTitle(title);
    if (title.length < 6) continue;
    let url;
    try {
      url = new URL(href, source.base).toString();
    } catch {
      continue;
    }
    if (!/^https?:\/\//.test(url)) continue;
    items.push({
      date,
      category: categoryFor(text + " " + title, source.category),
      title,
      url: normalizeUrl(url),
    });
  }
  return items;
}

// Some official lists put the date and category outside the link,
// inside the same list item: <li>2026.12.25 RELEASE <a>title</a></li>
function parseListItems(html, source) {
  const items = [];
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
  let match;
  while ((match = liRe.exec(html)) !== null) {
    const inner = match[1];
    const text = stripTags(inner);
    const dateMatch = text.match(/(20\d{2})[.\/](\d{1,2})[.\/](\d{1,2})/);
    if (!dateMatch) continue;
    const anchor = inner.match(/<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!anchor) continue;
    const title = cleanTitle(stripTags(anchor[2]));
    if (title.length < 6) continue;
    const date =
      dateMatch[1] + "-" + dateMatch[2].padStart(2, "0") + "-" +
      dateMatch[3].padStart(2, "0");
    const todayJst = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
    if (date > todayJst) continue;
    const recentCutoff = new Date(Date.now() + 9 * 3600000 - 21 * 86400000)
      .toISOString().slice(0, 10);
    if (date < recentCutoff) continue;
    if (/20\d{2}[.\/]\d{1,2}[.\/]\d{1,2}\s*-\s*20\d{2}[.\/]/.test(text)) continue;
    let url;
    try {
      url = new URL(anchor[1].replace(/&amp;/g, "&"), source.base).toString();
    } catch {
      continue;
    }
    if (!/^https?:\/\//.test(url)) continue;
    items.push({
      date,
      category: categoryFor(text + " " + title, source.category),
      title,
      url: normalizeUrl(url),
    });
  }
  return items;
}

// Strict attribution. targetIds hold only the people named in the title,
// or the group id alone when the item is about the whole group. A member
// item must not carry the group id (it would leak to other members), and
// a group item must not list every member. The site expands registrations:
// group registration covers member items, member registration covers
// group items.
function normalizeNameText(text) {
  return text.replace(/[\u301c\uff5e]/g, "~");
}
function targetIdsFor(title, data) {
  const ids = [];
  const flat = normalizeNameText(title);
  // Drop parenthetical affiliation such as （NEWS）: it is not a subject.
  const noParen = flat.replace(/（[^）]*）/g, "");
  for (const group of data.groups) {
    const gname = normalizeNameText(group.name);
    const hits = group.members.filter((m) => flat.includes(m.name));
    const groupSubject = noParen.includes(gname);
    if (hits.length && hits.length === group.members.length) {
      ids.push(group.id);
    } else if (hits.length && !groupSubject) {
      for (const m of hits) ids.push(group.id + ":" + m.name);
    } else if (hits.length && groupSubject) {
      const lead =
        noParen.trim().replace(/^[「【\s]+/, "").startsWith(gname) ||
        noParen.includes("「" + gname) ||
        noParen.includes(gname + "の") ||
        noParen.includes(gname + "ファンクラブ");
      if (lead) ids.push(group.id);
      else for (const m of hits) ids.push(group.id + ":" + m.name);
    } else if (groupSubject) {
      ids.push(group.id);
    }
  }
  for (const solo of data.solos) {
    if (flat.includes(solo.name)) ids.push(solo.id);
  }
  return [...new Set(ids)];
}

function categoryFix(item) {
  if (
    /グッズ|新写真|新商品|販売情報|販売決定/.test(item.title) &&
    !/Blu-ray|DVD/.test(item.title)
  )
    return "goods";
  if (/生配信/.test(item.title) && item.category === "live") return "appearance";
  return item.category;
}

function baseUrl(url) {
  return normalizeUrl(url).split("?")[0].replace(/\/$/, "");
}

// Same official page announced twice (e.g. famikura photo sale) is one
// item. Different venues of the same tour share a page but are distinct.
const VENUES = ["大阪", "東京", "神奈川", "名古屋", "福岡", "北海道", "宮城", "新潟", "静岡", "広島"];
function dedupeKey(item) {
  const venue = VENUES.find((v) => item.title.includes(v + "公演")) || "";
  return baseUrl(item.url) + "|" + venue;
}

// Re-apply attribution/category rules and drop duplicates, denylisted and
// unattributable items, so old errors do not survive auto-updates.
function cleanExisting(data) {
  const deny = new Set((data.denylist || []).map(baseUrl));
  const seen = new Set();
  const kept = [];
  for (const u of data.updates) {
    u.title = u.title.replace(/^NEW\s+/, "").trim();
    u.targetIds = targetIdsFor(u.title, data);
    u.category = categoryFix(u);
    if (!u.targetIds.length || deny.has(baseUrl(u.url))) continue;
    const key = dedupeKey(u);
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(u);
  }
  data.updates = kept;
  data.schedules = data.schedules.filter((s) => {
    const manual = (s.targetIds || []).filter((id) =>
      id.includes(":") && !s.title.includes(id.split(":")[1])
    );
    s.targetIds = [...new Set([...targetIdsFor(s.title, data), ...manual])];
    if (s.kind === "broadcast" && s.title.includes("公開")) s.kind = "appearance";
    return s.targetIds.length > 0;
  });
}

// A future date written in a title (YYYY年M月D日) also becomes a schedule,
// only when the title says what happens on that date.
function scheduleFrom(item, today) {
  if (!/放送|発売|公開|開催|配信|公演|上演/.test(item.title)) return null;
  const m = item.title.match(/(20\d{2})年(\d{1,2})月(\d{1,2})日/);
  if (!m) return null;
  const date =
    m[1] + "-" + m[2].padStart(2, "0") + "-" + m[3].padStart(2, "0");
  if (date < today) return null;
  return {
    id: "s-" + item.id,
    date,
    kind: item.category,
    title: item.title,
    url: item.url,
    targetIds: item.targetIds,
  };
}

async function fetchSource(source) {
  const res = await fetch(source.url, {
    headers: { "user-agent": "STARTO.INFO updater (public official news check)" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(source.name + " HTTP " + res.status);
  const html = await res.text();
  const byKey = new Map();
  for (const item of [...parseAnchors(html, source), ...parseListItems(html, source)]) {
    byKey.set(item.url + "|" + item.title, item);
  }
  return [...byKey.values()];
}

async function main() {
  const data = JSON.parse(await readFile(dataPath, "utf8"));
  cleanExisting(data);
  const before = JSON.stringify({ u: data.updates, s: data.schedules });
  const prevMeta = data.meta || {};
  const prevStatus = JSON.stringify(
    (prevMeta.sources || []).map((s) => [s.name, s.ok])
  );

  const fetched = [];
  let okSources = 0;
  const sourceStatus = [];
  for (const source of SOURCES) {
    try {
      const items = await fetchSource(source);
      okSources++;
      sourceStatus.push({ name: source.name, ok: true, items: items.length });
      console.log(source.name + ": " + items.length + " dated items");
      fetched.push(...items);
    } catch (err) {
      sourceStatus.push({ name: source.name, ok: false });
      console.error(source.name + " failed, keeping existing data: " + err.message);
    }
  }
  const nowIso = new Date().toISOString();
  const statusChanged =
    JSON.stringify(sourceStatus.map((s) => [s.name, s.ok])) !== prevStatus;
  // Record fetch status in meta, but only write data.json when items
  // changed or the success/failure status changed. Writing on every run
  // just to bump timestamps would create a commit every 6 hours.
  // So meta.lastFetchAt means "last fetch that was recorded", and
  // data.updatedAt means "last time items changed".
  data.meta = {
    lastFetchAt: okSources > 0 ? nowIso : prevMeta.lastFetchAt || null,
    lastAttemptAt: nowIso,
    sources: sourceStatus,
  };
  if (okSources === 0) {
    if (statusChanged) {
      await writeFile(dataPath, JSON.stringify(data, null, 1) + "\n", "utf8");
      console.log("All sources failed. Failure status recorded, items preserved.");
    } else {
      console.log("All sources failed. data.json left unchanged.");
    }
    return;
  }

  const deny = new Set((data.denylist || []).map(baseUrl));
  const seen = new Set(data.updates.map((u) => dedupeKey(u)));
  const today = new Date().toISOString().slice(0, 10);
  let added = 0;
  for (const item of fetched) {
    if (deny.has(baseUrl(item.url))) continue;
    const key = dedupeKey(item);
    if (seen.has(key)) continue;
    const targetIds = targetIdsFor(item.title, data);
    if (!targetIds.length) continue;
    seen.add(key);
    const entry = {
      id: "u-" + Buffer.from(item.url + "|" + item.title).toString("base64url").slice(0, 16),
      date: item.date,
      category: categoryFix(item),
      title: item.title,
      url: item.url,
      targetIds,
    };
    data.updates.push(entry);
    const schedule = scheduleFrom(entry, today);
    if (
      schedule &&
      !data.schedules.some((s) => s.url === schedule.url && s.date === schedule.date)
    ) {
      data.schedules.push(schedule);
    }
    added++;
  }

  data.updates.sort((a, b) =>
    a.date === b.date ? String(a.id).localeCompare(String(b.id)) : a.date < b.date ? 1 : -1
  );
  data.updates = data.updates.slice(0, 300);
  // Keep past schedules as history for about 6 months, capped in total.
  const cutoff = new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10);
  data.schedules = data.schedules
    .filter((s) => s.date >= cutoff)
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .slice(-300);

  const after = JSON.stringify({ u: data.updates, s: data.schedules });
  if (after === before && !statusChanged) {
    console.log("No changes. data.json left unchanged.");
    return;
  }
  if (after !== before) data.updatedAt = nowIso;
  await writeFile(dataPath, JSON.stringify(data, null, 1) + "\n", "utf8");
  console.log(
    after !== before
      ? "Added " + added + " new items. data.json updated."
      : "Fetch status changed. data.json meta updated."
  );
}

main().catch((err) => {
  // Never break the scheduled run or corrupt data on unexpected errors.
  console.error("Updater error, data.json preserved: " + err.message);
  process.exit(0);
});
