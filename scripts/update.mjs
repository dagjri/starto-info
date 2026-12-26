// STARTO.INFO data updater.
// Fetches a few public official pages, extracts dated news items,
// merges new ones into ../data.json, and preserves existing data on failure.
// No external dependencies. Run: node scripts/update.mjs
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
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
    .replace(/^NEW(?=[\s【])\s*/, "")
    .trim();
}

function normalizeUrl(url) {
  try {
    const u = new URL(url);
    // Drop tracking params that do not change the page content.
    // Content params such as ?tab=goods are kept.
    for (const key of [...u.searchParams.keys()])
      if (key === "ima" || key === "cd" || key.startsWith("utm_"))
        u.searchParams.delete(key);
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
  // Full URL including the query string: ?tab=goods and ?tab=ticket are
  // different information. Same page announced twice (different titles)
  // is one item; different venues of one tour stay distinct.
  const venue = VENUES.find((v) => item.title.includes(v + "公演")) || "";
  return normalizeUrl(item.url) + "|" + venue;
}

// Unique, stable item id from the full URL and title. The old scheme
// truncated a base64 of the URL, so different articles could share an id
// and read state leaked between them.
function itemId(prefix, url, title) {
  return prefix + "-" + createHash("sha256")
    .update(normalizeUrl(url) + "|" + title).digest("hex").slice(0, 16);
}

const PUBLISHERS = [
  [/^starto\.jp$/, "STARTO公式"],
  [/^corporate\.starto\.jp$/, "STARTO公式"],
  [/famikura-store\.jp$/, "ファミクラストア"],
  [/familyclub\.jp$/, "FAMILY CLUB"],
  [/universal-music\.co\.jp$/, "ユニバーサルミュージック"],
  [/storm-labels\.co\.jp$/, "Storm Labels"],
  [/mentrecording\.jp$/, "MENT RECORDING"],
  [/ponycanyon\.co\.jp$/, "ポニーキャニオン"],
  [/tbs\.co\.jp$/, "TBS"],
  [/ntv\.co\.jp$/, "日本テレビ"],
  [/tv-asahi\.co\.jp$/, "テレビ朝日"],
  [/fujitv\.co\.jp$/, "フジテレビ"],
  [/mbs\.jp$/, "MBS"],
  [/ktv\.jp$/, "カンテレ"],
  [/toho-movie\.jp$|toho\.co\.jp$/, "東宝"],
  [/shochiku\.co\.jp$/, "松竹"],
  [/toei.*\.co\.jp$/, "東映"],
  [/gaga\.ne\.jp$/, "ギャガ"],
  [/culture-pub\.jp$/, "文化放送"],
  [/1242\.com$/, "ニッポン放送"],
];
function publisherFor(url) {
  try {
    const host = new URL(url).hostname;
    for (const [re, name] of PUBLISHERS) if (re.test(host)) return name;
    return host.replace(/^www\./, "");
  } catch { return "公式ページ"; }
}

const CAT_LABEL = {live:"ライブ・舞台", release:"リリース",
  appearance:"出演", broadcast:"出演", goods:"グッズ", info:"お知らせ"};

// Deterministic summary from title facts only, used when the source page
// has no usable description. Never adds facts not in the title.
function subjectNames(item, data) {
  const names = [];
  for (const id of item.targetIds || []) {
    if (id.includes(":")) names.push(id.split(":")[1]);
    else {
      const g = data.groups.find((x) => x.id === id);
      const solo = data.solos.find((x) => x.id === id);
      if (g) names.push(g.name); else if (solo) names.push(solo.name);
    }
  }
  return names;
}
function fallbackSummary(item, data) {
  const names = subjectNames(item, data);
  const who = names.length > 2
    ? names.slice(0, 2).join("・") + "ほか" + (names.length - 2) + "人"
    : names.join("・");
  const work = item.title.match(/「([^」]{2,40})」/);
  const cat = CAT_LABEL[item.category || item.kind] || "お知らせ";
  let text = (who ? who + "の" : "") + cat + "情報";
  if (work) text += "。「" + work[1] + "」について";
  const dateM = item.title.match(/(20\d{2})年(\d{1,2})月(\d{1,2})日/);
  if (dateM) text += "、" + dateM[1] + "年" + Number(dateM[2]) + "月" +
    Number(dateM[3]) + "日の日程が案内されています";
  return text + "。詳細は公式ページで確認できます。";
}

function decodeEntities(text) {
  return text
    .replace(/&hellip;/g, "…").replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}
function metaContent(html, key) {
  const patterns = [
    new RegExp('<meta[^>]+(?:property|name)="' + key + '"[^>]+content="([^"]*)"', "i"),
    new RegExp('<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="' + key + '"', "i"),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1].trim()) return decodeEntities(m[1]).replace(/\s+/g, " ").trim();
  }
  return "";
}
function truncateSummary(text, max) {
  let clean = cleanTitle(decodeEntities(text)).replace(/\s+/g, " ").trim();
  // Source descriptions are sometimes cut mid-parenthesis.
  if ((clean.match(/（/g) || []).length > (clean.match(/）/g) || []).length)
    clean = clean.replace(/（[^）]*$/, "…");
  if (clean.length <= max) return clean;
  let cut = clean.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("、"));
  if (lastStop > max * 0.5) cut = cut.slice(0, lastStop + 1);
  else cut = cut.replace(/[（(：:・\s]+$/, "") + "…";
  return cut;
}
const GENERIC_DESC = /番組情報ページです|公式サイトです|オフィシャルサイト|トップページ|ホームページです/;
function extractSummary(html, item) {
  let desc = metaContent(html, "og:description") || metaContent(html, "description");
  if (!desc || desc.length < 15 || GENERIC_DESC.test(desc)) {
    const paras = [...html.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((m) => stripTags(m[1]))
      .filter((t) => t.length >= 30 && t.length <= 400 && !GENERIC_DESC.test(t));
    desc = paras[0] || "";
  }
  // Drop greeting boilerplate sentences.
  desc = desc.replace(/^平素より[^。]*。/, "").trim();
  if (!desc || desc.length < 15) return "";
  if (desc === item.title) return "";
  // Reject English boilerplate descriptions (link-in-bio pages etc.).
  const jp = (desc.match(/[\u3040-\u30ff\u4e00-\u9fff]/g) || []).length;
  if (jp < desc.length * 0.3) return "";
  return truncateSummary(desc, 80);
}
function extractAttachments(html, pageUrl) {
  const out = [];
  const seen = new Set([normalizeUrl(pageUrl)]);
  function add(label, url, kind) {
    let abs;
    try { abs = new URL(decodeEntities(url), pageUrl).toString(); } catch { return; }
    if (!/^https?:\/\//.test(abs) || seen.has(normalizeUrl(abs))) return;
    seen.add(normalizeUrl(abs));
    out.push({ label, url: abs, kind });
  }
  const ogImage = metaContent(html, "og:image");
  if (ogImage && !/logo|ogp|default|noimage/i.test(ogImage))
    add("画像", ogImage, "image");
  const anchorRe = /<a\b[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null && out.length < 4) {
    const href = decodeEntities(m[1]);
    const text = stripTags(m[2]);
    if (/\.pdf(\?|$)/i.test(href)) add(text.slice(0, 24) || "PDF資料", href, "pdf");
    else if (/youtube\.com\/(watch|shorts|live)|youtu\.be\/|vimeo\.com\/\d/.test(href))
      add("動画", href, "video");
    else if (/eplus\.jp|pia\.jp|lawson-ticket|ticket\.|\/ticket/.test(href))
      add("チケット", href, "ticket");
    else if (/famikura-store\.jp|store\.|shop\./.test(href) &&
             /グッズ|商品|ストア|購入|販売/.test(text))
      add("グッズ", href, "goods");
  }
  return out.slice(0, 4);
}
// Fetch the item's official page once and fill summary/attachments.
// Failure keeps the deterministic fallback summary; never throws.
async function enrichItem(item, data) {
  item.publisher = publisherFor(item.url);
  if (!item.summary) {
    item.summary = fallbackSummary(item, data);
    item.summaryKind = "fallback";
  }
  if (!Array.isArray(item.attachments)) item.attachments = [];
  try {
    const res = await fetch(item.url, {
      headers: { "user-agent": "STARTO.INFO updater (public official news check)" },
      signal: AbortSignal.timeout(10000),
      redirect: "follow",
    });
    if (!res.ok) return false;
    const html = await res.text();
    const summary = extractSummary(html, item);
    if (summary) { item.summary = summary; item.summaryKind = "page"; }
    const atts = extractAttachments(html, item.url);
    if (atts.length) item.attachments = atts;
    return true;
  } catch { return false; }
}
async function enrichItems(items, data, limit) {
  const byUrl = new Map();
  for (const it of items) {
    if (it.summaryKind === "page") continue;
    if (!byUrl.has(it.url)) byUrl.set(it.url, []);
    byUrl.get(it.url).push(it);
  }
  const queue = [...byUrl.values()].slice(0, limit);
  let done = 0;
  const workers = Array.from({length: Math.min(4, queue.length)}, async () => {
    while (queue.length) {
      const group = queue.shift();
      const first = group[0];
      if (await enrichItem(first, data)) done++;
      for (const other of group.slice(1)) {
        other.publisher = first.publisher;
        if (first.summaryKind === "page") {
          other.summary = first.summary;
          other.summaryKind = "page";
        }
        if (first.attachments.length) other.attachments = first.attachments;
      }
    }
  });
  await Promise.all(workers);
  return done;
}

// Re-apply attribution/category rules and drop duplicates, denylisted and
// unattributable items, so old errors do not survive auto-updates.
function cleanExisting(data) {
  const deny = new Set((data.denylist || []).map(baseUrl));
  const seen = new Set();
  const kept = [];
  for (const u of data.updates) {
    u.title = u.title.replace(/^NEW(?=[\s【])\s*/, "").trim();
    const newId = itemId("u", u.url, u.title);
    if (u.id !== newId) { u.legacyId = u.legacyId || u.id; u.id = newId; }
    u.publisher = publisherFor(u.url);
    if (!Array.isArray(u.attachments)) u.attachments = [];
    u.targetIds = targetIdsFor(u.title, data);
    if (!u.summary) { u.summary = fallbackSummary(u, data); u.summaryKind = "fallback"; }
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
    const newSid = itemId("s", s.url, s.title + "|" + s.date);
    if (s.id !== newSid) { s.legacyId = s.legacyId || s.id; s.id = newSid; }
    s.publisher = publisherFor(s.url);
    if (!s.summary) { s.summary = fallbackSummary(s, data); s.summaryKind = "fallback"; }
    if (!Array.isArray(s.attachments)) s.attachments = [];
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
    id: itemId("s", item.url, item.title + "|" + date),
    date,
    kind: item.category,
    title: item.title,
    url: item.url,
    targetIds: item.targetIds,
    summary: item.summary || "",
    summaryKind: item.summaryKind || "fallback",
    attachments: item.attachments || [],
    publisher: item.publisher || publisherFor(item.url),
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
  const prevItems = {};
  for (const ps of prevMeta.sources || []) prevItems[ps.name] = ps.items || 0;
  for (const source of SOURCES) {
    try {
      if (process.env.UPDATE_SIMULATE_FAIL === "1")
        throw new Error("simulated failure (UPDATE_SIMULATE_FAIL=1)");
      const items = await fetchSource(source);
      // Zero parsed items where the source used to return some means the
      // page structure changed or fetching broke: record as failure.
      if (items.length === 0 && prevItems[source.name] > 0) {
        sourceStatus.push({ name: source.name, ok: false, items: 0,
          error: "zero items parsed (previously " + prevItems[source.name] + ")" });
        console.error(source.name + ": zero items parsed, recorded as failure");
        continue;
      }
      okSources++;
      sourceStatus.push({ name: source.name, ok: true, items: items.length });
      console.log(source.name + ": " + items.length + " dated items");
      fetched.push(...items);
    } catch (err) {
      sourceStatus.push({ name: source.name, ok: false, items: 0, error: err.message });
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
  if (okSources === 0)
    data.meta.lastError = "all sources failed or returned zero items";
  if (okSources === 0) {
    // Always record the failure in meta and fail the workflow visibly.
    // Items themselves are preserved exactly as they were.
    await writeFile(dataPath, JSON.stringify(data, null, 1) + "\n", "utf8");
    console.error("All sources failed. Failure recorded in meta, items preserved.");
    process.exitCode = 1;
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
      id: itemId("u", item.url, item.title),
      date: item.date,
      category: categoryFix(item),
      title: item.title,
      url: item.url,
      targetIds,
      summary: "",
      summaryKind: "fallback",
      attachments: [],
      publisher: publisherFor(item.url),
    };
    entry.summary = fallbackSummary(entry, data);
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

  const enrichLimit = Number(process.env.ENRICH_LIMIT || 30);
  const enriched = await enrichItems(
    [...data.updates, ...data.schedules], data, enrichLimit);
  if (enriched) console.log("Enriched summaries from " + enriched + " official pages.");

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

main().catch(async (err) => {
  // Record the failure in meta (items preserved) and fail visibly so the
  // scheduled workflow shows red instead of silently succeeding.
  console.error("Updater error, items preserved: " + err.message);
  try {
    const data = JSON.parse(await readFile(dataPath, "utf8"));
    data.meta = Object.assign({}, data.meta, {
      lastAttemptAt: new Date().toISOString(),
      lastError: err.message,
    });
    await writeFile(dataPath, JSON.stringify(data, null, 1) + "\n", "utf8");
  } catch {}
  process.exit(1);
});
