import { getStore } from "@netlify/blobs";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

const BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const OWNER_CHAT_ID = process.env.OWNER_CHAT_ID;

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const CHUNK_SIZE = 80; // photos per PDF file, keeps each file well under Telegram's 50MB limit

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

export default async () => {
  if (!OWNER_CHAT_ID) {
    console.log("Backup skipped: OWNER_CHAT_ID not configured.");
    return new Response("Skipped: missing OWNER_CHAT_ID");
  }

  const all = await getAllMeta();
  const photos = all.filter((m) => m.type !== "video");
  const videoCount = all.length - photos.length;

  if (all.length === 0) {
    return new Response("Nothing to back up");
  }

  await sendMessage(
    OWNER_CHAT_ID,
    `Ежемесячный бэкап альбома: ${photos.length} фото${videoCount ? `, ${videoCount} видео (в PDF не входят — они остаются на сайте)` : ""}, отправляю...`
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
    await sendPdfDocument(OWNER_CHAT_ID, bytes, filename);
  }

  await sendMessage(OWNER_CHAT_ID, "Бэкап завершён ✅");

  return new Response("OK");
};

export const config = { schedule: "@monthly" };
