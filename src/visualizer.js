const sharp = require("sharp");
const {
  getKyivNow,
  timeToMinutes,
  calcTotalOutageMinutes,
  formatDurationUk,
} = require("./svitloApi");

const WIDTH = 1200;
const HEIGHT = 540;
const BAR_X = 64;
const BAR_W = 1072;
const BAR_H = 52;

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function renderDayRow({ title, dateStr, dayData, y, showNowMarker, nowMinutes }) {
  const parts = [];

  // Title & badge
  parts.push(
    `<text x="${BAR_X}" y="${y}" fill="#f8fafc" font-size="24" font-weight="700" font-family="DejaVu Sans, sans-serif">${escapeXml(title)} · ${escapeXml(dateStr)}</text>`
  );

  if (!dayData) {
    parts.push(
      `<rect x="${BAR_X}" y="${y + 18}" width="${BAR_W}" height="${BAR_H}" rx="10" fill="#1e293b" stroke="#334155" stroke-width="1.5" stroke-dasharray="6 6"/>`
    );
    parts.push(
      `<text x="${BAR_X + BAR_W / 2}" y="${y + 50}" text-anchor="middle" fill="#94a3b8" font-size="18" font-family="DejaVu Sans, sans-serif">Графік ще не опубліковано</text>`
    );
    return parts.join("\n");
  }

  const totalMin = calcTotalOutageMinutes(dayData.intervals);
  const badgeText =
    dayData.intervals.length === 0
      ? "Без відключень"
      : `Без світла: ${formatDurationUk(totalMin)}`;
  const badgeColor = dayData.intervals.length === 0 ? "#166534" : "#7f1d1d";
  const badgeTextColor = dayData.intervals.length === 0 ? "#bbf7d0" : "#fecaca";

  parts.push(
    `<rect x="${BAR_X + BAR_W - 250}" y="${y - 24}" width="250" height="32" rx="16" fill="${badgeColor}"/>`
  );
  parts.push(
    `<text x="${BAR_X + BAR_W - 125}" y="${y - 3}" text-anchor="middle" fill="${badgeTextColor}" font-size="16" font-weight="600" font-family="DejaVu Sans, sans-serif">${escapeXml(badgeText)}</text>`
  );

  const barY = y + 18;

  // Base green bar (power ON)
  parts.push(
    `<rect x="${BAR_X}" y="${barY}" width="${BAR_W}" height="${BAR_H}" rx="10" fill="#22c55e"/>`
  );

  // Clip path for rounded bar segments
  const clipId = `clip-${y}`;
  parts.push(
    `<defs><clipPath id="${clipId}"><rect x="${BAR_X}" y="${barY}" width="${BAR_W}" height="${BAR_H}" rx="10"/></clipPath></defs>`
  );
  parts.push(`<g clip-path="url(#${clipId})">`);

  for (const iv of dayData.intervals) {
    const startMin = timeToMinutes(iv.from);
    let endMin = timeToMinutes(iv.to);
    if (endMin === 0 && startMin > 0) endMin = 24 * 60;
    const x = BAR_X + (startMin / 1440) * BAR_W;
    const w = Math.max(2, ((endMin - startMin) / 1440) * BAR_W);
    const fill = iv.status === 2 ? "#f59e0b" : "#ef4444";
    parts.push(`<rect x="${x.toFixed(1)}" y="${barY}" width="${w.toFixed(1)}" height="${BAR_H}" fill="${fill}"/>`);
  }

  // Subtle hour divider lines
  for (let h = 1; h < 24; h++) {
    const hx = BAR_X + (h / 24) * BAR_W;
    const opacity = h % 6 === 0 ? "0.38" : "0.18";
    parts.push(
      `<line x1="${hx.toFixed(1)}" y1="${barY}" x2="${hx.toFixed(1)}" y2="${barY + BAR_H}" stroke="#0f172a" stroke-width="1.5" stroke-opacity="${opacity}"/>`
    );
  }
  parts.push(`</g>`);

  // Hour labels (00, 02, 04, ..., 24)
  for (let h = 0; h <= 24; h += 2) {
    const hx = BAR_X + (h / 24) * BAR_W;
    const label = String(h).padStart(2, "0");
    parts.push(
      `<text x="${hx.toFixed(1)}" y="${barY + BAR_H + 22}" text-anchor="middle" fill="#94a3b8" font-size="14" font-family="DejaVu Sans, sans-serif">${label}</text>`
    );
  }

  // Current time marker
  if (showNowMarker) {
    const nx = BAR_X + (nowMinutes / 1440) * BAR_W;
    parts.push(
      `<line x1="${nx.toFixed(1)}" y1="${barY - 8}" x2="${nx.toFixed(1)}" y2="${barY + BAR_H + 6}" stroke="#38bdf8" stroke-width="3.5"/>`
    );
    parts.push(
      `<circle cx="${nx.toFixed(1)}" cy="${barY - 8}" r="5" fill="#38bdf8"/>`
    );
  }

  // Interval summary line below hours
  const intervalSummary =
    dayData.intervals.length === 0
      ? "Світло протягом усієї доби"
      : dayData.intervals
          .map((iv) => `${iv.from}–${iv.to}${iv.status === 2 ? "?" : ""}`)
          .join("   •   ");

  parts.push(
    `<text x="${BAR_X}" y="${barY + BAR_H + 50}" fill="#cbd5e1" font-size="16" font-family="DejaVu Sans, sans-serif">${escapeXml(intervalSummary)}</text>`
  );

  return parts.join("\n");
}

async function renderScheduleImage(schedule) {
  const now = getKyivNow();

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
  </defs>

  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)"/>
  <rect x="24" y="24" width="${WIDTH - 48}" height="${HEIGHT - 48}" rx="20" fill="#0b1220" fill-opacity="0.72" stroke="#334155" stroke-width="1.5"/>

  <!-- Header -->
  <text x="${BAR_X}" y="76" fill="#f8fafc" font-size="32" font-weight="700" font-family="DejaVu Sans, sans-serif">Графік відключень • Черга ${escapeXml(schedule.queue)}</text>
  <text x="${BAR_X + BAR_W}" y="74" text-anchor="end" fill="#94a3b8" font-size="18" font-family="DejaVu Sans, sans-serif">Оновлено: ${escapeXml(now.dateStr)} ${escapeXml(now.timeStr)}</text>
  <line x1="${BAR_X}" y1="96" x2="${BAR_X + BAR_W}" y2="96" stroke="#1e293b" stroke-width="2"/>

  <!-- Today -->
  ${renderDayRow({
    title: "Сьогодні",
    dateStr: schedule.todayDate,
    dayData: schedule.today,
    y: 146,
    showNowMarker: true,
    nowMinutes: now.minutesFromMidnight,
  })}

  <!-- Tomorrow -->
  ${renderDayRow({
    title: "Завтра",
    dateStr: schedule.tomorrowDate,
    dayData: schedule.tomorrow,
    y: 318,
    showNowMarker: false,
    nowMinutes: 0,
  })}

  <!-- Legend -->
  <g transform="translate(${BAR_X}, 474)">
    <rect x="0" y="0" width="18" height="18" rx="4" fill="#22c55e"/>
    <text x="26" y="15" fill="#cbd5e1" font-size="16" font-family="DejaVu Sans, sans-serif">Світло є</text>

    <rect x="145" y="0" width="18" height="18" rx="4" fill="#ef4444"/>
    <text x="171" y="15" fill="#cbd5e1" font-size="16" font-family="DejaVu Sans, sans-serif">Відключення</text>

    <rect x="318" y="0" width="18" height="18" rx="4" fill="#f59e0b"/>
    <text x="344" y="15" fill="#cbd5e1" font-size="16" font-family="DejaVu Sans, sans-serif">Можливе відключення</text>

    <line x1="575" y1="0" x2="575" y2="18" stroke="#38bdf8" stroke-width="3.5"/>
    <text x="587" y="15" fill="#cbd5e1" font-size="16" font-family="DejaVu Sans, sans-serif">Зараз (${escapeXml(now.timeStr)})</text>

    <text x="${BAR_W}" y="15" text-anchor="end" fill="#64748b" font-size="14" font-family="DejaVu Sans, sans-serif">svitlo.oe.if.ua</text>
  </g>
</svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}

module.exports = {
  renderScheduleImage,
};
