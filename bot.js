// Telegram-бот для Watch Together. Без внешних пакетов: нужен только Node 18+.
// Запускается из server.js, если заданы переменные BOT_TOKEN и PUBLIC_URL.

module.exports = function startBot({ token, publicUrl, preload }) {
  const base = publicUrl.replace(/\/+$/, "");
  const api = async (method, body) => {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body || {})
    });
    return res.json();
  };
  const newRoom = () => "room-" + Math.random().toString(36).slice(2, 8);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const HELP =
    "🎬 Смотрите видео вместе!\n\n" +
    "• Пришли мне ссылку на видео (YouTube, Vimeo, прямую .mp4 или .m3u8) — я создам комнату с этим видео.\n" +
    "• /new — создать пустую комнату.\n\n" +
    "Кто первым откроет комнату, тот становится создателем: только он может ставить на паузу.";

  async function sendRoom(msg, videoUrl) {
    const chatId = msg.chat.id;
    const room = newRoom();
    if (videoUrl) preload(room, videoUrl);
    const link = `${base}/#${room}`;
    const isPrivate = msg.chat.type === "private";
    const shareUrl =
      "https://t.me/share/url?url=" + encodeURIComponent(link) +
      "&text=" + encodeURIComponent("Смотрим вместе 🎬");
    const open = isPrivate
      ? { text: "▶️ Открыть комнату", web_app: { url: link } }
      : { text: "▶️ Открыть комнату", url: link };
    await api("sendMessage", {
      chat_id: chatId,
      text: `Комната готова: ${room}\n${videoUrl ? "Видео уже загружено.\n" : ""}Открой её первым, а потом отправь друзьям кнопкой ниже.\n\n${link}`,
      disable_web_page_preview: true,
      reply_markup: { inline_keyboard: [[open], [{ text: "📨 Отправить друзьям", url: shareUrl }]] }
    });
  }

  async function onMessage(msg) {
    if (!msg || !msg.chat) return;
    const text = (msg.text || "").trim();
    if (!text) return;
    if (/^\/(start|help)\b/i.test(text)) {
      return api("sendMessage", { chat_id: msg.chat.id, text: HELP });
    }
    if (/^\/(new|room)\b/i.test(text)) return sendRoom(msg, "");
    const m = text.match(/https?:\/\/\S+/i);
    if (m) {
      try {
        const u = new URL(m[0]);
        if (["http:", "https:"].includes(u.protocol)) return sendRoom(msg, u.href);
      } catch {}
    }
    if (msg.chat.type === "private") {
      return api("sendMessage", { chat_id: msg.chat.id, text: "Пришли ссылку на видео или команду /new." });
    }
  }

  async function loop() {
    let offset = 0;
    try { await api("deleteWebhook"); } catch {}
    for (;;) {
      try {
        const r = await api("getUpdates", { offset, timeout: 30, allowed_updates: ["message"] });
        if (!r.ok) {
          console.log("Telegram:", r.description || "ошибка getUpdates");
          await sleep(5000);
          continue;
        }
        for (const u of r.result) {
          offset = u.update_id + 1;
          onMessage(u.message).catch((e) => console.log("bot error:", e.message));
        }
      } catch (e) {
        console.log("bot network error:", e.message);
        await sleep(5000);
      }
    }
  }

  if (typeof fetch !== "function") {
    console.log("Бот не запущен: нужен Node.js 18 или новее.");
    return;
  }
  api("getMe").then((r) => console.log(r.ok ? `Telegram-бот запущен: @${r.result.username}` : "Неверный BOT_TOKEN"));
  loop();
};
