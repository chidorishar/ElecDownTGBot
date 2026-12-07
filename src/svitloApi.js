const { getRandomGachiQuote } = require("./quotes");
const axios = require("axios");

const VALID_QUEUES = [
  "1.1", "1.2",
  "2.1", "2.2",
  "3.1", "3.2",
  "4.1", "4.2",
  "5.1", "5.2",
  "6.1", "6.2",
];

const DEFAULT_HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
  Accept: "application/json, text/plain, */*",
  Origin: "https://svitlo.oe.if.ua",
  Referer: "https://svitlo.oe.if.ua/",
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function getKyivNow() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Kyiv",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = Number(map.hour === "24" ? "0" : map.hour);
  const minute = Number(map.minute);
  return {
    day: Number(map.day),
    month: Number(map.month),
    year: Number(map.year),
    dateStr: `${map.day}.${map.month}.${map.year}`,
    timeStr: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    minutesFromMidnight: hour * 60 + minute,
  };
}

// DST-safe Kyiv calendar date calculation using noon UTC
function getKyivDateParts(offsetDays = 0) {
  const { year, month, day } = getKyivNow();
  const target = new Date(Date.UTC(year, month - 1, day + offsetDays, 12, 0, 0));
  const formatter = new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  return formatter.format(target); // DD.MM.YYYY
}

function timeToMinutes(hhmm) {
  if (!hhmm || typeof hhmm !== "string") return 0;
  const [h, m] = hhmm.split(":").map(Number);
  const total = (h || 0) * 60 + (m || 0);
  return Math.max(0, Math.min(1440, total));
}

function normalizeIntervals(rawIntervals) {
  if (!Array.isArray(rawIntervals)) return [];
  return rawIntervals
    .filter((item) => item && typeof item === "object")
    .map((item) => ({
      from: String(item.from || "").trim(),
      to: String(item.to || "").trim(),
      status: Number(item.status ?? 1),
    }))
    .filter((item) => item.from && item.to)
    .sort((a, b) => timeToMinutes(a.from) - timeToMinutes(b.from));
}

function extractDay(rows, targetDate, queue) {
  if (!Array.isArray(rows)) return null;
  const matching = rows.filter((r) => r && r.eventDate === targetDate);
  if (matching.length === 0) return null;
  const row = matching[matching.length - 1];
  const rawList = row.queues && row.queues[queue] ? row.queues[queue] : [];
  const intervals = normalizeIntervals(rawList);
  return {
    eventDate: row.eventDate,
    scheduleApprovedSince: row.scheduleApprovedSince || null,
    intervals,
  };
}

function buildDayHash(dayData) {
  if (!dayData) return null;
  return dayData.intervals
    .map((i) => `${i.from}-${i.to}:${i.status}`)
    .join("|");
}

async function fetchScheduleByQueue(queue) {
  if (!VALID_QUEUES.includes(queue)) {
    throw new Error(`Invalid queue: ${queue}`);
  }

  const response = await axios.get("https://be-svitlo.oe.if.ua/schedule-by-queue", {
    params: { queue },
    headers: DEFAULT_HEADERS,
    timeout: 15000,
  });

  const rows = Array.isArray(response.data) ? response.data : response.data?.schedule || [];
  const todayDate = getKyivDateParts(0);
  const tomorrowDate = getKyivDateParts(1);

  const today = extractDay(rows, todayDate, queue);
  const tomorrow = extractDay(rows, tomorrowDate, queue);

  return {
    queue,
    todayDate,
    tomorrowDate,
    today,
    tomorrow,
    todayHash: buildDayHash(today),
    tomorrowHash: buildDayHash(tomorrow),
  };
}

async function findQueueBySearch(query) {
  const trimmed = String(query || "").trim().slice(0, 120);
  if (!trimmed) return null;
  const isAccount = /^\d+$/.test(trimmed);

  const payload = new URLSearchParams({
    accountNumber: isAccount ? trimmed : "",
    userSearchChoice: "pob",
    address: isAccount ? "" : trimmed,
  }).toString();

  const response = await axios.post(
    "https://be-svitlo.oe.if.ua/schedule-by-search",
    payload,
    {
      headers: {
        ...DEFAULT_HEADERS,
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
      },
      timeout: 15000,
    }
  );

  const current = response.data?.current;
  if (current && current.hasQueue === "yes" && current.queue && current.subQueue) {
    const candidate = `${current.queue}.${current.subQueue}`;
    return VALID_QUEUES.includes(candidate) ? candidate : null;
  }
  return null;
}

function getCurrentStatus(todayData, nowMinutes) {
  if (!todayData) return { state: "unknown", label: "Немає даних на сьогодні" };
  for (const iv of todayData.intervals) {
    const start = timeToMinutes(iv.from);
    let end = timeToMinutes(iv.to);
    if (end === 0 && start > 0) end = 24 * 60;
    if (nowMinutes >= start && nowMinutes < end) {
      if (iv.status === 2) {
        return { state: "possible", label: `🟡 Можливе відключення (до ${escapeHtml(iv.to)})` };
      }
      return { state: "off", label: `🔴 Зараз відключення (до ${escapeHtml(iv.to)})` };
    }
  }
  const upcoming = todayData.intervals.find((iv) => timeToMinutes(iv.from) > nowMinutes);
  if (upcoming) {
    return { state: "on", label: `🟢 Зараз світло є (вимкнення о ${escapeHtml(upcoming.from)})` };
  }
  return { state: "on", label: "🟢 Зараз світло є (вимкнень більше не заплановано)" };
}

function calcTotalOutageMinutes(intervals) {
  return intervals.reduce((sum, iv) => {
    const start = timeToMinutes(iv.from);
    let end = timeToMinutes(iv.to);
    if (end === 0 && start > 0) end = 24 * 60;
    return sum + Math.max(0, end - start);
  }, 0);
}

function formatDurationUk(totalMinutes) {
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  if (h === 0) return `${m} хв`;
  if (m === 0) return `${h} год`;
  return `${h} год ${m} хв`;
}

function formatDayBlock(title, dateStr, dayData, maxLines = Infinity, includeApproved = true) {
  if (!dayData) {
    return `<b>${escapeHtml(title)}</b> <tg-spoiler>(${escapeHtml(dateStr)})</tg-spoiler><b>:</b>\n<i>Графік ще не опубліковано</i>`;
  }
  if (dayData.intervals.length === 0) {
    return `<b>${escapeHtml(title)}</b> <tg-spoiler>(${escapeHtml(dateStr)})</tg-spoiler><b>:</b>\n🟢 Відключень не заплановано`;
  }

  const totalCount = dayData.intervals.length;
  const visible = dayData.intervals.slice(0, maxLines);
  const lines = visible.map((iv) => {
    const icon = iv.status === 2 ? "🟡" : "🔴";
    const note = iv.status === 2 ? " (можливо)" : "";
    return `${icon} ${escapeHtml(iv.from)} – ${escapeHtml(iv.to)}${note}`;
  });
  if (totalCount > visible.length) {
    lines.push(`<i>…та ще ${totalCount - visible.length} інтервал(ів) — див. зображення</i>`);
  }

  const total = formatDurationUk(calcTotalOutageMinutes(dayData.intervals));
  const approved =
    includeApproved && dayData.scheduleApprovedSince
      ? `\n<tg-spoiler><i>Затверджено: ${escapeHtml(dayData.scheduleApprovedSince)}</i></tg-spoiler>`
      : "";
  return `<b>${escapeHtml(title)}</b> <tg-spoiler>(${escapeHtml(dateStr)}) • без світла ~${total}</tg-spoiler>:\n${lines.join("\n")}${approved}`;
}

function formatScheduleCaption(schedule, prefix = "", options = {}) {
  const now = getKyivNow();
  const status = getCurrentStatus(schedule.today, now.minutesFromMidnight);
  const header = prefix ? `${prefix}\n\n` : "";

  let quoteLine = "";
  if (options.includeQuote) {
    const hasOutage =
      typeof options.hasOutage === "boolean"
        ? options.hasOutage
        : Boolean(schedule.today?.intervals?.length || schedule.tomorrow?.intervals?.length);
    const q = getRandomGachiQuote(hasOutage);
    quoteLine = `\n<tg-spoiler><i>«${escapeHtml(q.text)}» @${escapeHtml(q.author)}</i></tg-spoiler>`;
  }

  const build = (maxLines, includeApproved) =>
    [
      `${header}⚡️ <b>Черга ${escapeHtml(schedule.queue)}</b>`,
      status.label,
      "",
      formatDayBlock("📅 Сьогодні", schedule.todayDate, schedule.today, maxLines, includeApproved),
      "",
      formatDayBlock("📆 Завтра", schedule.tomorrowDate, schedule.tomorrow, maxLines, includeApproved),
      "",
      `<tg-spoiler>🕒 Перевірено: ${now.dateStr} ${now.timeStr}</tg-spoiler>${quoteLine}`,
    ].join("\n");

  // Gracefully compact caption without ever breaking HTML tags
  const attempts = [
    [Infinity, true],
    [Infinity, false],
    [8, false],
    [4, false],
    [2, false],
    [0, false],
  ];
  for (const [maxLines, includeApproved] of attempts) {
    const candidate = build(maxLines, includeApproved);
    if (candidate.length <= 1024) {
      return candidate;
    }
  }
  return `⚡️ <b>Черга ${escapeHtml(schedule.queue)}</b>\n${status.label}`;
}

module.exports = {
  VALID_QUEUES,
  escapeHtml,
  getKyivNow,
  getKyivDateParts,
  timeToMinutes,
  normalizeIntervals,
  buildDayHash,
  fetchScheduleByQueue,
  findQueueBySearch,
  getCurrentStatus,
  calcTotalOutageMinutes,
  formatDurationUk,
  formatScheduleCaption,
};
