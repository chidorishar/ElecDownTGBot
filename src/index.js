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

const POLL_INTERVAL_MINUTES = Math.max(1, Number(process.env.POLL_INTERVAL_MINUTES) || 5);
const POLL_INTERVAL_MS = POLL_INTERVAL_MINUTES * 60 * 1000;

const bot = new Bot(token);
const state = loadState();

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

async function sendScheduleCard(ctx, queue, prefix = "") {
  const schedule = await fetchScheduleByQueue(queue);
  const imgBuffer = await renderScheduleImage(schedule);
  const caption = formatScheduleCaption(schedule, prefix);

  // Cache initial hash if missing
  if (!state.schedules[queue]) {
    state.schedules[queue] = {
      todayHash: schedule.todayHash,
      tomorrowHash: schedule.tomorrowHash,
      lastCheckedAt: new Date().toISOString(),
    };
    saveState(state);
  }

  await ctx.replyWithPhoto(new InputFile(imgBuffer, `schedule_${queue}.png`), {
    caption,
    parse_mode: "HTML",
    reply_markup: getMainKeyboard(),
  });
}

async function handleShowSchedule(ctx) {
  const user = getUser(ctx.chat.id);
  if (!user.queue) {
    return ctx.reply(
      "Спочатку оберіть вашу чергу відключень:",
      { reply_markup: getQueueInlineKeyboard() }
    );
  }

  try {
    await ctx.replyWithChatAction("upload_photo");
    await sendScheduleCard(ctx, user.queue);
  } catch (err) {
    console.error(`Error sending schedule for queue ${user.queue}:`, err.message);
    await ctx.reply("⚠️ Не вдалося отримати графік з svitlo.oe.if.ua. Спробуйте ще раз трохи пізніше.");
  }
}

function toggleNotifications(ctx, forceValue = null) {
  const user = getUser(ctx.chat.id);
  if (!user.queue) {
    return ctx.reply(
      "Спочатку оберіть чергу, щоб увімкнути сповіщення:",
      { reply_markup: getQueueInlineKeyboard() }
    );
  }

  user.monitoring = forceValue !== null ? forceValue : !user.monitoring;
  user.updatedAt = new Date().toISOString();
  saveState(state);

  if (user.monitoring) {
    return ctx.reply(
      `🔔 Сповіщення <b>УВІМКНЕНО</b> для черги <b>${user.queue}</b>.\nПеревіряю сайт кожні ${POLL_INTERVAL_MINUTES} хв і повідомлю, якщо графік зміниться.`,
      { parse_mode: "HTML", reply_markup: getMainKeyboard() }
    );
  }
  return ctx.reply(
    `🔕 Сповіщення <b>ВИМКНЕНО</b> для черги <b>${user.queue}</b>.`,
    { parse_mode: "HTML", reply_markup: getMainKeyboard() }
  );
}

// Commands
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

bot.command("stopInfo", (ctx) => toggleNotifications(ctx, false));
bot.command("stop", (ctx) => toggleNotifications(ctx, false));

bot.command("status", (ctx) => {
  const user = getUser(ctx.chat.id);
  const qText = user.queue ? `<b>${user.queue}</b>` : "не обрано";
  const mText = user.monitoring ? "🔔 Увімкнено" : "🔕 Вимкнено";
  return ctx.reply(
    `ℹ️ <b>Статус моніторингу</b>\n• Черга: ${qText}\n• Сповіщення про зміни: ${mText}\n• Інтервал перевірки: кожні ${POLL_INTERVAL_MINUTES} хв`,
    { parse_mode: "HTML", reply_markup: getMainKeyboard() }
  );
});

bot.command("address", async (ctx) => {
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

    const user = getUser(ctx.chat.id);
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

// Inline queue selection callback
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
    `✅ Обрано чергу <b>${queue}</b>. Сповіщення про зміни графіка увімкнено (перевірка кожні ${POLL_INTERVAL_MINUTES} хв).`,
    { parse_mode: "HTML" }
  );

  try {
    await sendScheduleCard(ctx, queue);
  } catch (err) {
    console.error(`Error fetching initial schedule for ${queue}:`, err.message);
  }
});

// Reply keyboard button handlers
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
    `ℹ️ <b>Статус моніторингу</b>\n• Черга: ${qText}\n• Сповіщення про зміни: ${mText}\n• Інтервал перевірки: кожні ${POLL_INTERVAL_MINUTES} хв`,
    { parse_mode: "HTML", reply_markup: getMainKeyboard() }
  );
});

// Background polling for schedule changes
let isPolling = false;

async function pollSchedules() {
  if (isPolling) return;
  isPolling = true;

  try {
    const subscribersByQueue = new Map();
    for (const [chatId, user] of Object.entries(state.users)) {
      if (user.monitoring && user.queue) {
        if (!subscribersByQueue.has(user.queue)) {
          subscribersByQueue.set(user.queue, []);
        }
        subscribersByQueue.get(user.queue).push(chatId);
      }
    }

    for (const [queue, chatIds] of subscribersByQueue.entries()) {
      try {
        const schedule = await fetchScheduleByQueue(queue);
        const prev = state.schedules[queue];

        if (!prev) {
          state.schedules[queue] = {
            todayHash: schedule.todayHash,
            tomorrowHash: schedule.tomorrowHash,
            lastCheckedAt: new Date().toISOString(),
          };
          saveState(state);
          continue;
        }

        const todayChanged = prev.todayHash !== schedule.todayHash;
        const tomorrowChanged = prev.tomorrowHash !== schedule.tomorrowHash;

        if (todayChanged || tomorrowChanged) {
          state.schedules[queue] = {
            todayHash: schedule.todayHash,
            tomorrowHash: schedule.tomorrowHash,
            lastCheckedAt: new Date().toISOString(),
          };
          saveState(state);

          const changeReasons = [];
          if (todayChanged) changeReasons.push("сьогодні");
          if (tomorrowChanged) changeReasons.push("завтра");

          const imgBuffer = await renderScheduleImage(schedule);
          const caption = formatScheduleCaption(
            schedule,
            `🔄 <b>Графік на ${changeReasons.join(" та ")} змінився!</b>`
          );

          for (const chatId of chatIds) {
            try {
              await bot.api.sendPhoto(
                chatId,
                new InputFile(imgBuffer, `schedule_${queue}.png`),
                { caption, parse_mode: "HTML" }
              );
            } catch (sendErr) {
              console.error(`Failed to notify ${chatId}:`, sendErr.message);
              if (sendErr.error_code === 403 && state.users[chatId]) {
                state.users[chatId].monitoring = false;
                saveState(state);
              }
            }
          }
        } else {
          state.schedules[queue].lastCheckedAt = new Date().toISOString();
          saveState(state);
        }
      } catch (queueErr) {
        console.error(`Polling error for queue ${queue}:`, queueErr.message);
      }
    }
  } finally {
    isPolling = false;
  }
}

const pollTimer = setInterval(pollSchedules, POLL_INTERVAL_MS);

// Graceful shutdown for Docker
function shutdown(signal) {
  console.log(`Received ${signal}, shutting down...`);
  clearInterval(pollTimer);
  bot.stop();
  process.exit(0);
}
process.once("SIGINT", () => shutdown("SIGINT"));
process.once("SIGTERM", () => shutdown("SIGTERM"));

bot.catch((err) => {
  console.error("Bot error:", err);
});

bot.start({
  onStart: (botInfo) => {
    console.log(`Бот @${botInfo.username} успішно запущений! Інтервал перевірки: ${POLL_INTERVAL_MINUTES} хв.`);
    pollSchedules();
  },
});
