const { Bot } = require("grammy");
const axios = require("axios");

//TG bot token
require("dotenv").config();
const token = process.env.BOT_TOKEN;
if (!token) {
  console.error("Token missed!");
  process.exit(1);
}

const bot = new Bot(token);
const activeIntervals = new Map();

// Функція, яка формує та надсилає повідомлення
async function sendUpdate(ctx) {
  const data = await getPowerSchedule();
  if (!data) {
    return ctx.reply("⚠️ Не вдалося оновити дані.");
  }

  const timeStamp = new Date().toLocaleTimeString("uk-UA");
  const message = JSON.stringify(data, null, 2).substring(0, 100);

  await ctx.reply(`Отримані дані:\n\`\`\`json\n${message}\n\`\`\``, {
    parse_mode: "MarkdownV2",
  });
}

bot.command("getInfo", async (ctx) => {
  const chatId = ctx.chat.id;

  if (activeIntervals.has(chatId)) {
    return ctx.reply(
      "🔄 Автооновлення вже увімкнено для цього чату (кожні 5 хв).",
    );
  }

  ctx.reply(
    "✅ Активував моніторинг. Буду надсилати оновлення кожні 5 хвилин.",
  );
  await sendUpdate(ctx);
  const intervalId = setInterval(() => sendUpdate(ctx), 5 * 60 * 1000);
  activeIntervals.set(chatId, intervalId);
});

// Додамо команду для зупинки, щоб бот не спамив вічно
bot.command("stopInfo", (ctx) => {
  const chatId = ctx.chat.id;
  if (activeIntervals.has(chatId)) {
    clearInterval(activeIntervals.get(chatId));
    activeIntervals.delete(chatId);
    ctx.reply("🛑 Моніторинг зупинено.");
  } else {
    ctx.reply("ℹ️ Моніторинг і так не активний.");
  }
});

async function getPowerSchedule() {
  try {
    const response = await axios({
      method: "post",
      url: "https://be-svitlo.oe.if.ua/schedule-by-search",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
        "User-Agent": "Mozilla/5.0", // Мінімальний хедер, щоб сайт не блокував
      },
      // Виносимо дані в об'єкт, axios сам перетворить їх на потрібний формат
      data: new URLSearchParams({
        accountNumber: "",
        userSearchChoice: "pob",
        address: "Івано-Франківськ,Довженка,1", // Кириличні символи тепер читабельні
      }).toString(),
    });

    return response.data;
  } catch (error) {
    console.error("Request error:", error.message);
    return null;
  }
}

// STARTING THE BOT
bot.start({
  onStart: (botInfo) => {
    console.log(`Бот @${botInfo.username} успішно запущений!`);
  },
});
