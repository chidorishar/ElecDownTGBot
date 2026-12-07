const assert = require("assert");
const Module = require("module");

// Allow running unit tests even before npm install by stubbing axios if missing
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  try {
    return origLoad.apply(this, arguments);
  } catch (err) {
    if (request === "axios" && err.code === "MODULE_NOT_FOUND") {
      return {
        get: async () => ({ data: [] }),
        post: async () => ({ data: {} }),
      };
    }
    throw err;
  }
};

const {
  VALID_QUEUES,
  escapeHtml,
  getKyivDateParts,
  timeToMinutes,
  normalizeIntervals,
  buildDayHash,
  getCurrentStatus,
  formatScheduleCaption,
} = require("../src/svitloApi");

// 1. HTML escaping
assert.strictEqual(escapeHtml('<script>&">'), '&lt;script&gt;&amp;"&gt;');

// 2. DST-safe date parts
const today = getKyivDateParts(0);
const tomorrow = getKyivDateParts(1);
assert.match(today, /^\d{2}\.\d{2}\.\d{4}$/);
assert.match(tomorrow, /^\d{2}\.\d{2}\.\d{4}$/);
assert.notStrictEqual(today, tomorrow);

// 3. Interval normalization with malformed entries
const norm = normalizeIntervals([
  null,
  { from: "14:00", to: "16:00", status: 1 },
  { from: "08:00", to: "10:00", status: 2 },
  { from: "", to: "12:00" },
]);
assert.strictEqual(norm.length, 2);
assert.strictEqual(norm[0].from, "08:00");
assert.strictEqual(norm[1].from, "14:00");

// 4. Time clamping
assert.strictEqual(timeToMinutes("24:00"), 1440);
assert.strictEqual(timeToMinutes("99:99"), 1440);
assert.strictEqual(timeToMinutes("bad"), 0);

// 5. Caption length <= 1024 and balanced HTML tags even with 20 intervals
const manyIntervals = Array.from({ length: 20 }, (_, i) => ({
  from: `${String(i).padStart(2, "0")}:00`,
  to: `${String(i).padStart(2, "0")}:30`,
  status: i % 2 === 0 ? 1 : 2,
}));
const bigSchedule = {
  queue: "1.1",
  todayDate: today,
  tomorrowDate: tomorrow,
  today: {
    eventDate: today,
    scheduleApprovedSince: "03.12.2026 18:00",
    intervals: manyIntervals,
  },
  tomorrow: {
    eventDate: tomorrow,
    scheduleApprovedSince: "03.12.2026 18:00",
    intervals: manyIntervals,
  },
  todayHash: buildDayHash({ intervals: manyIntervals }),
  tomorrowHash: buildDayHash({ intervals: manyIntervals }),
};
const caption = formatScheduleCaption(
  bigSchedule,
  "🔄 <b>Графік змінився!</b>",
);
assert.ok(
  caption.length <= 1024,
  `Caption exceeded 1024 chars: ${caption.length}`,
);
assert.strictEqual(
  (caption.match(/<b>/g) || []).length,
  (caption.match(/<\/b>/g) || []).length,
);
assert.strictEqual(
  (caption.match(/<i>/g) || []).length,
  (caption.match(/<\/i>/g) || []).length,
);
assert.strictEqual(
  (caption.match(/<tg-spoiler>/g) || []).length,
  (caption.match(/<\/tg-spoiler>/g) || []).length,
);
assert.ok(caption.includes("<tg-spoiler>"), "Expected spoiler tags in caption");

// 6. Status detection
const st = getCurrentStatus(
  { intervals: [{ from: "10:00", to: "12:00", status: 1 }] },
  11 * 60,
);
assert.strictEqual(st.state, "off");
assert.strictEqual(VALID_QUEUES.length, 12);

// 7. Categorized gachi quote on schedule update
const { SAD_QUOTES, CELEBRATING_QUOTES } = require("../src/quotes");
const sadCaption = formatScheduleCaption(
  bigSchedule,
  "🔄 <b>Графік змінився!</b>",
  {
    includeQuote: true,
    hasOutage: true,
  },
);
assert.ok(sadCaption.length <= 1024);
assert.ok(SAD_QUOTES.some((q) => sadCaption.includes(`@${q.author}`)));

const happySchedule = {
  ...bigSchedule,
  today: { eventDate: today, intervals: [] },
  tomorrow: { eventDate: tomorrow, intervals: [] },
};
const happyCaption = formatScheduleCaption(
  happySchedule,
  "🔄 <b>Графік змінився!</b>",
  {
    includeQuote: true,
    hasOutage: false,
  },
);
assert.ok(happyCaption.length <= 1024);
assert.ok(
  CELEBRATING_QUOTES.some((q) => happyCaption.includes(`@${q.author}`)),
);
assert.strictEqual(
  (happyCaption.match(/<tg-spoiler>/g) || []).length,
  (happyCaption.match(/<\/tg-spoiler>/g) || []).length,
);

console.log("All unit tests passed!");
