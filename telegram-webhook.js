import { getStore } from "@netlify/blobs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const SITE_PIN = process.env.SITE_PIN;
const OWNER_CHAT_ID = process.env.OWNER_CHAT_ID;

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const CHUNK_SIZE = 80; // photos per PDF file, keeps each file well under Telegram's 50MB limit

const HELP_TEXT = [
  "Привет! Я сохраняю фото и видео в альбом «Воспоминания» 🌼",
  "",
  "Как пользоваться:",
  "• Просто пришли фото или видео — сохранится с сегодняшней датой.",
  "• Пришли с подписью, начинающейся с даты, например:",
  "  21.07.2026 гуляли в парке",
  "  или",
  "  2026-07-21 гуляли в парке",
  "  — сохранится именно эта дата, а остальной текст станет подписью.",
  "",
  "Команды:",
  "/help — показать эту инструкцию ещё раз"
].join("\n");

function store() {
  return getStore("memories");
}

async function sendMessage(chatId, text) {
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text })
  });
}

async function sendPdfDocument(chatId, bytes, filename) {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("document", new Blob([bytes], { type: "application/pdf" }), filename);
  await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/sendDocument`, {
    method: "POST",
    body: form
  });
}

async function isVerified(chatId) {
  if (!SITE_PIN) return true; // no PIN configured, bot is open
  const s = store();
  const v = await s.get(`verified:${chatId}`);
  return !!v;
}

async function setVerified(chatId) {
  const s = store();
  await s.set(`verified:${chatId}`, "1");
}

async function getAllMeta() {
  const s = store();
  const { blobs } = await s.list({ prefix: "meta:" });
  const items = await Promise.all(
    blobs.map(async (b) => {
      const raw = await s.get(b.key);
      return raw ? JSON.parse(raw) : null;
    })
  );
  let meta = items.filter(Boolean);

  // Merge in anything still sitting in the old single-file list from
  // before the per-item storage fix, same as the site's memories.js does.
  const oldRaw = await s.get("meta.json");
  if (oldRaw) {
    const old = JSON.parse(oldRaw);
    const knownIds = new Set(meta.map((m) => m.id));
    for (const record of old) {
      if (!knownIds.has(record.id)) {
        meta.push(record);
        knownIds.add(record.id);
      }
    }
  }

  return meta.sort((a, b) => a.id.localeCompare(b.id));
}

async function buildPdfChunk(chunkItems) {
  const s = store();
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);

  for (const m of chunkItems) {
    let bytes;
    try {
      bytes = await s.get(`img:${m.id}`, { type: "arrayBuffer" });
    } catch (e) {
      continue;
    }
    if (!bytes) continue;

    let image;
    try {
      image = await doc.embedJpg(bytes);
    } catch (e) {
      try {
        image = await doc.embedPng(bytes);
      } catch (e2) {
        continue;
      }
    }

    const page = doc.addPage([PAGE_W, PAGE_H]);
    const maxW = PAGE_W - 90;
    const maxH = PAGE_H - 140;
    const scale = Math.min(maxW / image.width, maxH / image.height, 1);
    const w = image.width * scale;
    const h = image.height * scale;
    page.drawImage(image, { x: (PAGE_W - w) / 2, y: PAGE_H - 70 - h, width: w, height: h });
    page.drawText(m.date, { x: 45, y: 40, size: 12, font, color: rgb(0.36, 0.18, 0.23) });
  }

  return doc.save();
}

async function sendBackupAsPdf(chatId) {
  const all = await getAllMeta();
  const photos = all.filter((m) => m.type !== "video");
  const videoCount = all.length - photos.length;

  if (all.length === 0) {
    await sendMessage(chatId, "Пока нечего архивировать.");
    return;
  }

  await sendMessage(
    chatId,
    `Готовлю бэкап: ${photos.length} фото${videoCount ? `, ${videoCount} видео (в PDF не входят — они остаются на сайте)` : ""}. Это может занять пару минут...`
  );

  const chunks = [];
  for (let i = 0; i < photos.length; i += CHUNK_SIZE) {
    chunks.push(photos.slice(i, i + CHUNK_SIZE));
  }

  for (let i = 0; i < chunks.length; i++) {
    const bytes = await buildPdfChunk(chunks[i]);
    const filename = chunks.length > 1
      ? `vospominaniya_chast_${i + 1}_iz_${chunks.length}.pdf`
      : `vospominaniya.pdf`;
    await sendPdfDocument(chatId, bytes, filename);
  }

  await sendMessage(chatId, "Бэкап отправлен 💛");
}

export default async (req) => {
  if (req.method !== "POST") return new Response("OK");

  const update = await req.json();
  const msg = update.message;
  if (!msg) return new Response("OK");

  const chatId = msg.chat.id;
  const text = (msg.text || "").trim();

  // ---- PIN gate ----
  if (!(await isVerified(chatId))) {
    if (SITE_PIN && text === SITE_PIN) {
      await setVerified(chatId);
      await sendMessage(chatId, "Код верный 💛\n\n" + HELP_TEXT);
    } else {
      await sendMessage(chatId, "Привет! Введи код доступа, чтобы пользоваться альбомом.");
    }
    return new Response("OK");
  }

  // ---- text commands ----
  if (!msg.photo && !msg.video) {
    const lower = text.toLowerCase();

    if (lower === "/start" || lower === "/help") {
      await sendMessage(chatId, HELP_TEXT);
    } else if (lower === "/backup") {
      if (!OWNER_CHAT_ID || String(chatId) !== String(OWNER_CHAT_ID)) {
        await sendMessage(chatId, "Эта команда доступна только хозяину альбома.");
      } else {
        await sendBackupAsPdf(chatId);
      }
    } else {
      await sendMessage(chatId, "Пришли мне фото или видео, чтобы сохранить в альбом. /help покажет список команд.");
    }
    return new Response("OK");
  }

  // ---- photo or video ----
  const isVideo = !!msg.video;
  const fileObj = isVideo ? msg.video : msg.photo[msg.photo.length - 1];

  const fileInfoRes = await fetch(
    `https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${fileObj.file_id}`
  );
  const fileInfo = await fileInfoRes.json();
  const filePath = fileInfo.result.file_path;
  const fileUrl = `https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`;
  const fileRes = await fetch(fileUrl);
  const buf = Buffer.from(await fileRes.arrayBuffer());
  const mimeType = isVideo ? (msg.video.mime_type || "video/mp4") : "image/jpeg";

  // Caption can optionally start with a date: "21.07.2026 текст" or "2026-07-21 текст"
  let date = new Date(msg.date * 1000).toISOString().slice(0, 10);
  let caption = msg.caption || "";
  const dateMatch = caption.match(/^(\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4})\s*/);
  if (dateMatch) {
    const raw = dateMatch[1];
    date = raw.includes(".") ? raw.split(".").reverse().join("-") : raw;
    caption = caption.slice(dateMatch[0].length).trim();
  }

  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const s = store();
  await s.set(`img:${id}`, buf, { metadata: { mimeType } });
  await s.set(`meta:${id}`, JSON.stringify({ id, date, caption, type: isVideo ? "video" : "photo" }));

  await sendMessage(chatId, `Сохранено 💛 дата: ${date}${caption ? "\nподпись: " + caption : ""}`);

  return new Response("OK");
};

export const config = { path: "/api/telegram-webhook" };
