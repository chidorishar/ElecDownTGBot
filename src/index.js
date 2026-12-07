require("dotenv").config();
const { Bot, InlineKeyboard, Keyboard, InputFile } = require("grammy");
const { loadState, saveState } = require("./storage");
const {
  VALID_QUEUES,
  fetchScheduleByQueue,
  findQueueBySearch,
  formatScheduleCaption,
} = require("./svitloApi");
const { renderScheduleImage } = require("./visualizer");

const token = process.env.BOT_TOKEN;
if (!token) {
  console.error("BOT_TOKEN is missing! Set it in .env or environment variables.");
  process.exit(1);
}

function resolvePollIntervalMs() {
  const minMs = 1000;
  if (process.env.POLL_INTERVAL_MS) {
    return Math.max(minMs, Number(process.env.POLL_INTERVAL_MS) || 300000);
  }
  if (process.env.POLL_INTERVAL_SECONDS) {
    return Math.max(minMs, (Number(process.env.POLL_INTERVAL_SECONDS) || 300) * 1000);
  }
  if (process.env.POLL_INTERVAL_MINUTES) {
    return Math.max(minMs, (Number(process.env.POLL_INTERVAL_MINUTES) || 5) * 60 * 1000);
  }
  return 300000;
}

function formatIntervalLabel(ms) {
  if (ms < 1000) return `${ms} мс`;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec} сек`;
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return secs === 0 ? `${mins} хв` : `${mins} хв ${secs} сек`;
}

const POLL_INTERVAL_MS = resolvePollIntervalMs();
const POLL_INTERVAL_LABEL = formatIntervalLabel(POLL_INTERVAL_MS);
const ON_DEMAND_CACHE_TTL_MS = 60 * 1000;
const USER_COOLDOWN_MS = 5 * 1000;
const TELEGRAM_SEND_PACE_MS = 40;

const bot = new Bot(token);
const state = loadState();

const scheduleCache = new Map();
const userLastRequest = new Map();

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getMainKeyboard() {
  return new Keyboard()
    .text("📊 Графік зараз")
    .text("⚡️ Обрати чергу")
    .row()
    .text("🔔 Сповіщення")
    .text("ℹ️ Статус")
    .resized();
}

function getQueueInlineKeyboard() {
  const kb = new InlineKeyboard();
  VALID_QUEUES.forEach((q, idx) => {
    kb.text(`Черга ${q}`, `set_queue:${q}`);
    if ((idx + 1) % 3 === 0) kb.row();
  });
  return kb;
}

function getUser(chatId) {
  const key = String(chatId);
  if (!state.users[key]) {
    state.users[key] = {
      queue: null,
      monitoring: false,
      updatedAt: new Date().toISOString(),
    };
    saveState(state);
  }
  return state.users[key];
}

function updateStoredDates(queue, schedule) {
  const prevByDate = state.schedules[queue]?.byDate || {};
  const nextByDate = {};
  // Preserve prior hashes if API temporarily omits a date; prune older past dates
  if (schedule.todayHash !== null) {
    nextByDate[schedule.todayDate] = schedule.todayHash;
  } else if (prevByDate[schedule.todayDate] !== undefined) {
    nextByDate[schedule.todayDate] = prevByDate[schedule.todayDate];
  }

  if (schedule.tomorrowHash !== null) {
    nextByDate[schedule.tomorrowDate] = schedule.tomorrowHash;
  } else if (prevByDate[schedule.tomorrowDate] !== undefined) {
    nextByDate[schedule.tomorrowDate] = prevByDate[schedule.tomorrowDate];
  }

  state.schedules[queue] = {
    byDate: nextByDate,
    lastCheckedAt: new Date().toISOString(),
  };
  saveState(state);
}

async function getScheduleWithImage(queue, forceRefresh = false) {
  const cached = scheduleCache.get(queue);
  if (!forceRefresh && cached && Date.now() - cached.cachedAt < ON_DEMAND_CACHE_TTL_MS) {
    return cached;
  }
  const schedule = await fetchScheduleByQueue(queue);
  const imgBuffer = await renderScheduleImage(schedule);
  const entry = { schedule, imgBuffer, cachedAt: Date.now() };
  scheduleCache.set(queue, entry);
  return entry;
}

async function sendScheduleCard(ctx, queue, prefix = "") {
  const { schedule, imgBuffer } = await getScheduleWithImage(queue);
  const caption = formatScheduleCaption(schedule, prefix);

  if (!state.schedules[queue] || !state.schedules[queue].byDate) {
    updateStoredDates(queue, schedule);
  }

  await ctx.replyWithPhoto(new InputFile(imgBuffer, `schedule_${queue}.png`), {
    caption,
    parse_mode: "HTML",
    reply_markup: getMainKeyboard(),
  });
}

async function handleShowSchedule(ctx) {
  const chatId = String(ctx.chat.id);
  const user = getUser(chatId);
  if (!user.queue) {
    return ctx.reply("Спочатку оберіть вашу чергу відключень:", {
      reply_markup: getQueueInlineKeyboard(),
    });
  }

  const lastReq = userLastRequest.get(chatId) || 0;
  if (Date.now() - lastReq < USER_COOLDOWN_MS) {
    return ctx.reply("⏳ Зачекайте кілька секунд перед наступним запитом.");
  }
  if (userLastRequest.size > 1000) {
    const cutoff = Date.now() - USER_COOLDOWN_MS;
    for (const [k, ts] of userLastRequest.entries()) {
      if (ts < cutoff) userLastRequest.delete(k);
    }
  }
  userLastRequest.set(chatId, Date.now());

  try {
    await ctx.replyWithChatAction("upload_photo").catch(() => {});
    await sendScheduleCard(ctx, user.queue);
  } catch (err) {
    console.error(`Error sending schedule for queue ${user.queue}:`, err.message);
    await ctx.reply("⚠️ Не вдалося отримати графік з svitlo.oe.if.ua. Спробуйте ще раз трохи пізніше.");
  }
}

function toggleNotifications(ctx, forceValue = null) {
  const user = getUser(ctx.chat.id);
  if (!user.queue) {
    return ctx.reply("Спочатку оберіть чергу, щоб увімкнути сповіщення:", {
      reply_markup: getQueueInlineKeyboard(),
    });
  }

  user.monitoring = forceValue !== null ? forceValue : !user.monitoring;
  user.updatedAt = new Date().toISOString();
  saveState(state);

  if (user.monitoring) {
    return ctx.reply(
      `🔔 Сповіщення <b>УВІМКНЕНО</b> для черги <b>${user.queue}</b>.\nПеревіряю сайт кожні ${POLL_INTERVAL_LABEL} і повідомлю, якщо графік зміниться.`,
      { parse_mode: "HTML", reply_markup: getMainKeyboard() }
    );
  }
  return ctx.reply(
    `🔕 Сповіщення <b>ВИМКНЕНО</b> для черги <b>${user.queue}</b>.`,
    { parse_mode: "HTML", reply_markup: getMainKeyboard() }
  );
}

bot.command("start", async (ctx) => {
  const user = getUser(ctx.chat.id);
  const queueNote = user.queue
    ? `\n\nВаша поточна черга: <b>${user.queue}</b> (${user.monitoring ? "🔔 сповіщення увімкнено" : "🔕 сповіщення вимкнено"}).`
    : "\n\nОберіть вашу чергу нижче або скористайтесь <code>/address Івано-Франківськ,Довженка,1</code> для пошуку за адресою.";

  await ctx.reply(
    `👋 Вітаю! Я бот моніторингу графіків відключень <b>Прикарпаттяобленерго</b> (svitlo.oe.if.ua).${queueNote}`,
    {
      parse_mode: "HTML",
      reply_markup: getMainKeyboard(),
    }
  );

  if (!user.queue) {
    await ctx.reply("Оберіть чергу:", { reply_markup: getQueueInlineKeyboard() });
  }
});

bot.command(["schedule", "getInfo"], handleShowSchedule);

bot.command("queue", (ctx) => {
  return ctx.reply("Оберіть вашу чергу відключень:", {
    reply_markup: getQueueInlineKeyboard(),
  });
});

bot.command(["stopInfo", "stop"], (ctx) => toggleNotifications(ctx, false));

bot.command("status", (ctx) => {
  const user = getUser(ctx.chat.id);
  const qText = user.queue ? `<b>${user.queue}</b>` : "не обрано";
  const mText = user.monitoring ? "🔔 Увімкнено" : "🔕 Вимкнено";
  return ctx.reply(
    `ℹ️ <b>Статус моніторингу</b>\n• Черга: ${qText}\n• Сповіщення про зміни: ${mText}\n• Інтервал перевірки: кожні ${POLL_INTERVAL_LABEL}`,
    { parse_mode: "HTML", reply_markup: getMainKeyboard() }
  );
});

bot.command("address", async (ctx) => {
  const chatId = String(ctx.chat.id);
  const lastReq = userLastRequest.get(chatId) || 0;
  if (Date.now() - lastReq < USER_COOLDOWN_MS) {
    return ctx.reply("⏳ Зачекайте кілька секунд перед наступним запитом.");
  }
  if (userLastRequest.size > 1000) {
    const cutoff = Date.now() - USER_COOLDOWN_MS;
    for (const [k, ts] of userLastRequest.entries()) {
      if (ts < cutoff) userLastRequest.delete(k);
    }
  }
  userLastRequest.set(chatId, Date.now());

  const query = ctx.match?.trim();
  if (!query) {
    return ctx.reply(
      "Вкажіть адресу або особовий рахунок після команди, наприклад:\n<code>/address Івано-Франківськ,Довженка,1</code>",
      { parse_mode: "HTML" }
    );
  }

  try {
    const foundQueue = await findQueueBySearch(query);
    if (!foundQueue) {
      return ctx.reply("❌ Не вдалося знайти чергу за цим запитом. Перевірте формат або оберіть чергу вручну.", {
        reply_markup: getQueueInlineKeyboard(),
      });
    }

    const user = getUser(chatId);
    user.queue = foundQueue;
    user.monitoring = true;
    user.updatedAt = new Date().toISOString();
    saveState(state);

    await ctx.reply(`✅ Знайдено та збережено чергу <b>${foundQueue}</b>. Автосповіщення увімкнено.`, {
      parse_mode: "HTML",
    });
    await sendScheduleCard(ctx, foundQueue);
  } catch (err) {
    console.error("Address search error:", err.message);
    await ctx.reply("⚠️ Помилка під час пошуку адреси на svitlo.oe.if.ua.");
  }
});

bot.callbackQuery(/^set_queue:(.+)$/, async (ctx) => {
  const queue = ctx.match[1];
  if (!VALID_QUEUES.includes(queue)) {
    return ctx.answerCallbackQuery({ text: "Невідома черга", show_alert: true });
  }

  const user = getUser(ctx.chat.id);
  user.queue = queue;
  user.monitoring = true;
  user.updatedAt = new Date().toISOString();
  saveState(state);

  await ctx.answerCallbackQuery({ text: `Обрано чергу ${queue}` });
  await ctx.editMessageText(
    `✅ Обрано чергу <b>${queue}</b>. Сповіщення про зміни графіка увімкнено (перевірка кожні ${POLL_INTERVAL_LABEL}).`,
    { parse_mode: "HTML" }
  ).catch(() => {});

  try {
    await sendScheduleCard(ctx, queue);
  } catch (err) {
    console.error(`Error fetching initial schedule for ${queue}:`, err.message);
  }
});

bot.hears("📊 Графік зараз", handleShowSchedule);
bot.hears("⚡️ Обрати чергу", (ctx) =>
  ctx.reply("Оберіть вашу чергу відключень:", { reply_markup: getQueueInlineKeyboard() })
);
bot.hears("🔔 Сповіщення", (ctx) => toggleNotifications(ctx));
bot.hears("ℹ️ Статус", (ctx) => {
  const user = getUser(ctx.chat.id);
  const qText = user.queue ? `<b>${user.queue}</b>` : "не обрано";
  const mText = user.monitoring ? "🔔 Увімкнено" : "🔕 Вимкнено";
  return ctx.reply(
    `ℹ️ <b>Статус моніторингу</b>\n• Черга: ${qText}\n• Сповіщення про зміни: ${mText}\n• Інтервал перевірки: кожні ${POLL_INTERVAL_LABEL}`,
    { parse_mode: "HTML", reply_markup: getMainKeyboard() }
  );
});

async function notifySubscriber(chatId, queue, imgBuffer, caption) {
  try {
    await bot.api.sendPhoto(
      chatId,
      new InputFile(imgBuffer, `schedule_${queue}.png`),
      { caption, parse_mode: "HTML" }
    );
  } catch (sendErr) {
    if (sendErr.error_code === 429 && sendErr.parameters?.retry_after) {
      const waitMs = (sendErr.parameters.retry_after + 1) * 1000;
      await sleep(waitMs);
      try {
        await bot.api.sendPhoto(
          chatId,
          new InputFile(imgBuffer, `schedule_${queue}.png`),
          { caption, parse_mode: "HTML" }
        );
      } catch (retryErr) {
        console.error(`Retry failed for ${chatId}:`, retryErr.message);
      }
      return;
    }
    console.error(`Failed to notify ${chatId}:`, sendErr.message);
    if (sendErr.error_code === 403 && state.users[chatId]) {
      state.users[chatId].monitoring = false;
      saveState(state);
    }
  }
}

let isShuttingDown = false;
let pollTimeoutId = null;

async function checkSingleQueue(queue, chatIds) {
  const schedule = await fetchScheduleByQueue(queue);
  const prev = state.schedules[queue];

  // Seed baseline silently on first run (or migrating from older state format)
  if (!prev || !prev.byDate) {
    updateStoredDates(queue, schedule);
    return;
  }

  const prevByDate = prev.byDate;
  const todayChanged =
    schedule.todayHash !== null && prevByDate[schedule.todayDate] !== schedule.todayHash;
  const tomorrowChanged =
    schedule.tomorrowHash !== null && prevByDate[schedule.tomorrowDate] !== schedule.tomorrowHash;

  updateStoredDates(queue, schedule);

  if (todayChanged || tomorrowChanged) {
    const imgBuffer = await renderScheduleImage(schedule);
    scheduleCache.set(queue, { schedule, imgBuffer, cachedAt: Date.now() });

    const changeReasons = [];
    if (todayChanged) changeReasons.push("сьогодні");
    if (tomorrowChanged) changeReasons.push("завтра");

    const hasOutage =
      (todayChanged && (schedule.today?.intervals?.length || 0) > 0) ||
      (tomorrowChanged && (schedule.tomorrow?.intervals?.length || 0) > 0);

    const caption = formatScheduleCaption(
      schedule,
      `🔄 <b>Графік на ${changeReasons.join(" та ")} змінився!</b>`,
      { includeQuote: true, hasOutage }
    );

    for (let i = 0; i < chatIds.length; i++) {
      if (isShuttingDown) return;
      await notifySubscriber(chatIds[i], queue, imgBuffer, caption);
      if (i < chatIds.length - 1) {
        await sleep(TELEGRAM_SEND_PACE_MS);
      }
    }
  }
}

async function runStaggeredPollCycle() {
  if (isShuttingDown) return;

  const subscribersByQueue = new Map();
  for (const [chatId, user] of Object.entries(state.users)) {
    if (user.monitoring && user.queue) {
      if (!subscribersByQueue.has(user.queue)) {
        subscribersByQueue.set(user.queue, []);
      }
      subscribersByQueue.get(user.queue).push(chatId);
    }
  }

  const activeQueues = Array.from(subscribersByQueue.entries());
  if (activeQueues.length === 0) {
    pollTimeoutId = setTimeout(runStaggeredPollCycle, POLL_INTERVAL_MS);
    return;
  }

  const slotDelayMs = Math.max(500, Math.floor(POLL_INTERVAL_MS / activeQueues.length));
  let rateLimited = false;

  for (let i = 0; i < activeQueues.length; i++) {
    if (isShuttingDown) return;
    const [queue, chatIds] = activeQueues[i];

    try {
      await checkSingleQueue(queue, chatIds);
    } catch (err) {
      const status = err.response?.status;
      console.error(`Polling error for queue ${queue} (HTTP ${status || "N/A"}):`, err.message);
      if (status === 429 || status === 403) {
        console.warn("Rate limit or block detected; backing off for this cycle.");
        rateLimited = true;
        break;
      }
    }

    if (i < activeQueues.length - 1 && !isShuttingDown) {
      await sleep(slotDelayMs);
    }
  }

  if (!isShuttingDown) {
    const nextDelay = rateLimited ? POLL_INTERVAL_MS * 2 : slotDelayMs;
    pollTimeoutId = setTimeout(runStaggeredPollCycle, nextDelay);
  }
}

async function shutdown(signal) {
  console.log(`Received ${signal}, shutting down...`);
  isShuttingDown = true;
  if (pollTimeoutId) clearTimeout(pollTimeoutId);
  try {
    await bot.stop();
  } catch (err) {
    console.error("Error stopping bot:", err.message);
  }
  process.exit(0);
}

process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

bot.catch((err) => {
  console.error("Bot error:", err);
});

bot.start({
  onStart: (botInfo) => {
    console.log(`Бот @${botInfo.username} успішно запущений! Інтервал циклу: ${POLL_INTERVAL_LABEL}.`);
    runStaggeredPollCycle();
  },
});
