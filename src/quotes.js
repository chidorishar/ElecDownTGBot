const SAD_QUOTES = [
  { text: "От, лайно! Перепрошую...", author: "Steve Rambo" },
  { text: "Досить інтернету на сьогодні...", author: "Steve Rambo" },
  { text: "Ніби сумно відчуваю себе зараз...", author: "Van Darkholme" },
  { text: "Боже мій, який сором...", author: "Steve Rambo" },
  { text: "Це так сумно, друже...", author: "Danny Lee" },
  { text: "Ох, моє плече...", author: "Billy Herrington" },
  { text: "Тобі не варто було сюди приходити...", author: "Van Darkholme" },
  { text: "Пішов ти, шкіряний чоловіче!", author: "Mark Wolff" },
];

const CELEBRATING_QUOTES = [
  {
    text: "Гайда святкувати і смоктати шалену бджілку!",
    author: "Billy Herrington",
  },
  { text: "З величезним задоволенням!", author: "Steve Rambo" },
  { text: "Вітаємо в клубі, друже!", author: "Billy Herrington" },
  { text: "О так, сер!", author: "Steve Rambo" },
  { text: "Ось це вже зовсім інша справа!", author: "Billy Herrington" },
  { text: "Ідеально! Це просто фантастика!", author: "Van Darkholme" },
  { text: "Тріумф справжньої чоловічої дружби!", author: "Billy Herrington" },
  { text: "Ааах! Це глибоко!", author: "Mark Wolff" },
];

function getRandomGachiQuote(hasOutage) {
  const pool = hasOutage ? SAD_QUOTES : CELEBRATING_QUOTES;
  return pool[Math.floor(Math.random() * pool.length)];
}

module.exports = {
  SAD_QUOTES,
  CELEBRATING_QUOTES,
  getRandomGachiQuote,
};
