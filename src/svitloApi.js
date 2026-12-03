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

function getKyivDateParts(offsetDays = 0) {
  const now = new Date();
  const target = new Date(now.getTime() + offsetDays * 24 * 60 * 60 * 1000);
  const formatter = new Intl.DateTimeFormat("uk-UA", {
    timeZone: "Europe/Kyiv",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
  return formatter.format(target); // DD.MM.YYYY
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
    dateStr: `${map.day}.${map.month}.${map.year}`,
    timeStr: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
    minutesFromMidnight: hour * 60 + minute,
  };
}

function timeToMinutes(hhmm) {
  if (!hhmm || typeof hhmm !== "string") return 0;
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function normalizeIntervals(rawIntervals) {
  if (!Array.isArray(rawIntervals)) return [];
  return rawIntervals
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
  if (!dayData) return "NONE";
  const intervalsKey = dayData.intervals
    .map((i) => `${i.from}-${i.to}:${i.status}`)
    .join("|");
  return `${dayData.eventDate}#${intervalsKey}`;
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

function formatDayBlock(title, dateStr, dayData) {
  if (!dayData) {
    return `<b>${escapeHtml(title)} (${escapeHtml(dateStr)}):</b>\n<i>Графік ще не опубліковано</i>`;
  }
  if (dayData.intervals.length === 0) {
    return `<b>${escapeHtml(title)} (${escapeHtml(dateStr)}):</b>\n🟢 Відключень не заплановано`;
  }
  const lines = dayData.intervals.map((iv) => {
    const icon = iv.status === 2 ? "🟡" : "🔴";
    const note = iv.status === 2 ? " (можливо)" : "";
    return `${icon} ${escapeHtml(iv.from)} – ${escapeHtml(iv.to)}${note}`;
  });
  const total = formatDurationUk(calcTotalOutageMinutes(dayData.intervals));
  const approved = dayData.scheduleApprovedSince
    ? `\n<i>Затверджено: ${escapeHtml(dayData.scheduleApprovedSince)}</i>`
    : "";
  return `<b>${escapeHtml(title)} (${escapeHtml(dateStr)})</b> • без світла ~${total}:\n${lines.join("\n")}${approved}`;
}

function formatScheduleCaption(schedule, prefix = "") {
  const now = getKyivNow();
  const status = getCurrentStatus(schedule.today, now.minutesFromMidnight);
  const header = prefix ? `${prefix}\n\n` : "";

  const text = [
    `${header}⚡️ <b>Черга ${escapeHtml(schedule.queue)}</b>`,
    status.label,
    "",
    formatDayBlock("📅 Сьогодні", schedule.todayDate, schedule.today),
    "",
    formatDayBlock("📆 Завтра", schedule.tomorrowDate, schedule.tomorrow),
    "",
    `🕒 Перевірено: ${now.dateStr} ${now.timeStr}`,
  ].join("\n");

  // Telegram photo captions have a strict 1024-character limit
  if (text.length <= 1024) {
    return text;
  }
  return text.slice(0, 1020) + "...";
}

module.exports = {
  VALID_QUEUES,
  getKyivNow,
  timeToMinutes,
  fetchScheduleByQueue,
  findQueueBySearch,
  getCurrentStatus,
  calcTotalOutageMinutes,
  formatDurationUk,
  formatScheduleCaption,
};
