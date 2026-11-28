import { getStore } from "@netlify/blobs";

// Одноразовая рассылка: уведомляет всех пользователей бота об обновлении сайта.
// Флаг в хранилище гарантирует, что рассылка уйдёт ровно один раз.
const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const OWNER_CHAT_ID = process.env.OWNER_CHAT_ID;
const FLAG = "announced:theme-mothers-day";

export default async () => {
  const s = getStore("memories");
  if (await s.get(FLAG)) return;
  await s.set(FLAG, new Date().toISOString()); // ставим флаг заранее, чтобы не было дублей

  const { blobs } = await s.list({ prefix: "verified:" });
  const ids = new Set(blobs.map((b) => b.key.slice("verified:".length)));
  if (OWNER_CHAT_ID) ids.add(String(OWNER_CHAT_ID));

  const url = process.env.URL || "";
  const text = "Вышло обновление 🌼 На сайте «Воспоминания» появились темы оформления — загляни и переключи тему кнопкой в правом верхнем углу." + (url ? `\n${url}` : "");

  for (const chat_id of ids) {
    try {
      await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id, text })
      });
    } catch (e) {}
  }
};

export const config = { schedule: "*/10 * * * *" };
