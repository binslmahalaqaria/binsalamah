/**
 * WhatsApp link for the Bin Slmah CRM (unofficial "linked device", Baileys).
 * Several numbers ("sources") can be linked by QR: company numbers (managers)
 * and each employee's own number. The CRM page /admin/whatsapp is a unified
 * inbox over all of them.
 *
 * - Every request needs a Firebase ID token of an active staff member (verified
 *   with jose; the caller's staff doc is read over Firestore REST with their own
 *   token, so no service-account key is needed).
 * - Visibility is enforced here: managers see every source; others see a source
 *   if they own it, are its default employee, or it is shared with the team.
 * - Per source: data/sessions/<id>/auth (WhatsApp session) and store.json
 *   (recent text messages, chat tags). Source settings in data/sources.json.
 *   Keep data/ private; it is git-ignored.
 *
 * Run: npm start   (PORT, CRM_ORIGIN, FIREBASE_PROJECT_ID optional). See README.md.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import os from "node:os";
import pino from "pino";
import QRCode from "qrcode";
import { createRemoteJWKSet, jwtVerify } from "jose";
import makeWASocket, {
  Browsers, BufferJSON, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, isJidBroadcast, isJidGroup, isJidNewsletter,
  jidNormalizedUser, useMultiFileAuthState,
} from "@whiskeysockets/baileys";

const DIR = path.dirname(fileURLToPath(import.meta.url));
// DATA_DIR points at a persistent disk when hosted (e.g. a Railway volume); locally ./data.
const DATA = process.env.DATA_DIR || path.join(DIR, "data");
const SESS = path.join(DATA, "sessions");
const SOURCES_FILE = path.join(DATA, "sources.json");
fs.mkdirSync(SESS, { recursive: true });

/**
 * WhatsApp Web version to announce. WhatsApp refuses an old one with 405 «Connection Failure» (2026-12-01: every number
 * dropped). Baileys' own version file lags behind, so read the live revision from web.whatsapp.com first (cached 1 h),
 * then fall back to Baileys' file, then the library default.
 */
let waVer = { v: null, at: 0 };
async function waVersion() {
  if (waVer.v && Date.now() - waVer.at < 3600e3) return waVer.v;
  try {
    const r = await fetch("https://web.whatsapp.com/sw.js", {
      // Without the service-worker fetch headers WhatsApp answers 400.
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "*/*", "Accept-Language": "en-US,en;q=0.9",
        "Sec-Fetch-Dest": "serviceworker", "Sec-Fetch-Mode": "same-origin", "Sec-Fetch-Site": "same-origin", "Service-Worker": "script",
      },
      signal: AbortSignal.timeout(10e3),
    });
    const m = (await r.text()).match(/client_revision\\?["']?\s*:\s*(\d+)/);
    if (m) { waVer = { v: [2, 3000, Number(m[1])], at: Date.now() }; console.log("WA web version", waVer.v.join(".")); return waVer.v; }
  } catch (e) { console.warn("WA web version fetch failed:", e?.message); }
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));
  return version;
}

/**
 * A client's tracked file link (binslmahre.com/f/<code>, client 2026-12-01) shows in WhatsApp as a card: the project's
 * cover photo with «📄 ملف المشروع — <name> · PDF», so it looks like a file. Baileys only draws a preview when given
 * one, so it is built here from the site's /f/<code>?meta=1 (title, description, small JPEG). Any failure: plain text.
 */
async function trackedPreview(text) {
  const m = text.match(/https:\/\/www\.binslmahre\.com\/f\/([a-z0-9]{6,8})/);
  if (!m) return null;
  try {
    const meta = await fetch("https://www.binslmahre.com/f/" + m[1] + "?meta=1", { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null));
    if (!meta?.title) return null;
    let jpegThumbnail;
    if (meta.thumb) {
      const r = await fetch(meta.thumb, { headers: { Accept: "image/jpeg" }, signal: AbortSignal.timeout(8000) });
      if (r.ok && (r.headers.get("content-type") || "").includes("jpeg")) jpegThumbnail = Buffer.from(await r.arrayBuffer());
    }
    return { "canonical-url": m[0], "matched-text": m[0], title: meta.title, description: meta.description || "", ...(jpegThumbnail ? { jpegThumbnail } : {}) };
  } catch { return null; }
}

function envFromDotLocal(key) {
  try {
    const txt = fs.readFileSync(path.join(DIR, "..", ".env.local"), "utf8");
    const m = txt.match(new RegExp("^" + key + "=(.*)$", "m"));
    return m ? m[1].trim().replace(/^"|"$/g, "") : undefined;
  } catch {
    return undefined;
  }
}
const PORT = Number(process.env.PORT || 4100);
const PROJECT = process.env.FIREBASE_PROJECT_ID || envFromDotLocal("NEXT_PUBLIC_FIREBASE_PROJECT_ID");
const ORIGINS = (process.env.CRM_ORIGIN || "http://localhost:3000,https://www.binslmahre.com,https://binslmahre.com").split(",").map((s) => s.trim());
if (!PROJECT) throw new Error("FIREBASE_PROJECT_ID is not set");
// Warnings and errors go to the console as before. Lines about delivery (retry, receipts, sessions) are also kept
// in a short in-memory list a manager can read at /api/debug/log (client 2026-11-28: campaign messages not arriving).
const debugRing = [];
const debugPush = (o) => { debugRing.push(JSON.stringify({ t: new Date().toISOString(), ...o }).slice(0, 800)); if (debugRing.length > 400) debugRing.shift(); };
const log = pino({ level: "info" }, {
  write(line) {
    try {
      const o = JSON.parse(line);
      if (o.level >= 40) process.stdout.write(line);
      if (o.level >= 40 || /retry|receipt|ack|decrypt|session|prekey|relay|send/i.test(String(o.msg || ""))) debugPush({ lvl: o.level, msg: o.msg, ...(o.err ? { err: String(o.err?.message || o.err).slice(0, 300) } : {}), ...(o.attrs ? { attrs: o.attrs } : {}), ...(o.key ? { key: o.key } : {}) });
    } catch { /* not JSON */ }
  },
});
// One stray error from a WhatsApp session (a dropped socket, a failed media fetch…) must not take the whole service down:
// Node would exit and Railway would show «Deploy crashed» until it restarts. Log it and carry on.
process.on("uncaughtException", (e) => console.error("[uncaughtException]", e?.stack || e));
process.on("unhandledRejection", (e) => console.error("[unhandledRejection]", e?.stack || e));
const MAX_MSGS = 3000; // per chat; high enough to keep older messages pulled on demand

/* ---------------- sources (settings) ---------------- */
// { id, label, kind: "company" | "personal", ownerUid, defaultAssignee, visibility: "team" | "private", createdAt }
let sources = [];
try {
  sources = JSON.parse(fs.readFileSync(SOURCES_FILE, "utf8"));
} catch {
  sources = [];
}
// One-time migration from the single-number layout (data/auth + data/store.json).
if (!sources.length && fs.existsSync(path.join(DATA, "auth"))) {
  const id = "company-1";
  fs.mkdirSync(path.join(SESS, id), { recursive: true });
  fs.renameSync(path.join(DATA, "auth"), path.join(SESS, id, "auth"));
  if (fs.existsSync(path.join(DATA, "store.json"))) fs.renameSync(path.join(DATA, "store.json"), path.join(SESS, id, "store.json"));
  sources = [{ id, label: "رقم الشركة", kind: "company", ownerUid: null, defaultAssignee: null, visibility: "private", createdAt: Date.now() }];
}
const saveSources = () => fs.writeFileSync(SOURCES_FILE, JSON.stringify(sources, null, 2));
saveSources();

/* ---------------- one WhatsApp session per source ---------------- */
const skip = (jid) => !jid || isJidGroup(jid) || isJidBroadcast(jid) || isJidNewsletter(jid) || jid.endsWith("@newsletter");
function textOf(m) {
  const x = m?.message || {};
  const inner = x.ephemeralMessage?.message || x.viewOnceMessage?.message || x.viewOnceMessageV2?.message || x;
  if (inner.conversation) return inner.conversation;
  if (inner.extendedTextMessage?.text) return inner.extendedTextMessage.text;
  if (inner.imageMessage) return "[صورة]" + (inner.imageMessage.caption ? " " + inner.imageMessage.caption : "");
  if (inner.videoMessage) return "[فيديو]" + (inner.videoMessage.caption ? " " + inner.videoMessage.caption : "");
  if (inner.documentMessage) return "[مستند] " + (inner.documentMessage.fileName || "");
  if (inner.audioMessage) return "[رسالة صوتية]";
  if (inner.stickerMessage) return "[ملصق]";
  if (inner.locationMessage) return "[موقع]";
  if (inner.contactMessage) return "[جهة اتصال] " + (inner.contactMessage.displayName || "");
  return null;
}

/** Media on a message (voice note, image, video, file, sticker), or null — what the inbox needs to show and fetch it. */
function mediaOf(m) {
  const x = m?.message || {};
  const inner = x.ephemeralMessage?.message || x.viewOnceMessage?.message || x.viewOnceMessageV2?.message || x;
  const a = inner.audioMessage, i = inner.imageMessage, v = inner.videoMessage, d = inner.documentMessage, st = inner.stickerMessage;
  if (a) return { kind: "audio", mime: a.mimetype || "audio/ogg", secs: Number(a.seconds || 0), ptt: !!a.ptt };
  if (i) return { kind: "image", mime: i.mimetype || "image/jpeg", caption: i.caption || null };
  if (v) return { kind: "video", mime: v.mimetype || "video/mp4", secs: Number(v.seconds || 0), caption: v.caption || null };
  if (d) return { kind: "document", mime: d.mimetype || "application/octet-stream", name: d.fileName || d.title || "ملف", size: Number(d.fileLength || 0) };
  if (st) return { kind: "sticker", mime: st.mimetype || "image/webp" };
  return null;
}

/** ffmpeg turns browser recordings (webm/opus) into WhatsApp voice notes (ogg/opus). */
let FFMPEG = process.env.FFMPEG_PATH || null;
if (!FFMPEG) {
  try {
    const p = (await import("ffmpeg-static")).default;
    if (p && fs.existsSync(p)) FFMPEG = p;
  } catch { /* not installed */ }
}
FFMPEG ||= "ffmpeg";
function toOggOpus(buf) {
  return new Promise((ok, fail) => {
    const tmp = path.join(os.tmpdir(), "wa-" + crypto.randomUUID());
    fs.writeFileSync(tmp + ".in", buf);
    execFile(FFMPEG, ["-y", "-i", tmp + ".in", "-vn", "-ac", "1", "-ar", "48000", "-c:a", "libopus", "-b:a", "32k", "-f", "ogg", tmp + ".ogg"], { timeout: 60_000 }, (err) => {
      try {
        if (err) return fail(err);
        ok(fs.readFileSync(tmp + ".ogg"));
      } finally {
        fs.rmSync(tmp + ".in", { force: true });
        fs.rmSync(tmp + ".ogg", { force: true });
      }
    });
  });
}
const durationOf = (buf) => new Promise((ok) => {
  const tmp = path.join(os.tmpdir(), "wa-" + crypto.randomUUID() + ".ogg");
  fs.writeFileSync(tmp, buf);
  execFile(FFMPEG, ["-i", tmp, "-f", "null", "-"], { timeout: 30_000 }, (_e, _o, err) => {
    fs.rmSync(tmp, { force: true });
    const re = /time=(\d+):(\d+):(\d+(?:\.\d+)?)/g;
    let last = null, x;
    while ((x = re.exec(String(err || "")))) last = x;
    ok(last ? Math.max(1, Math.round(+last[1] * 3600 + +last[2] * 60 + +last[3])) : 0);
  });
});

const sessions = new Map(); // id -> session

function makeSession(src) {
  const dir = path.join(SESS, src.id);
  fs.mkdirSync(dir, { recursive: true });
  const storeFile = path.join(dir, "store.json");
  // The raw message of each media message (keys needed to download it from WhatsApp), kept apart from store.json.
  const mediaFile = path.join(dir, "media.json");
  const mediaDir = path.join(dir, "media");
  const s = {
    id: src.id, sock: null, stopped: false, dirty: false,
    state: { status: "starting", qr: null, me: null, since: Date.now(), sync: { progress: null, done: false, at: null } },
    store: { chats: {}, msgs: {}, names: {}, lid: {}, labels: {}, chatLabels: {}, labelsSynced: false },
  };
  try {
    Object.assign(s.store, JSON.parse(fs.readFileSync(storeFile, "utf8")));
  } catch {
    /* new */
  }
  s.media = {}; // message id -> raw WAMessage
  s.mediaDirty = false;
  try {
    s.media = JSON.parse(fs.readFileSync(mediaFile, "utf8"), BufferJSON.reviver);
  } catch {
    /* new */
  }
  s.mediaDir = mediaDir;
  for (const [id, l] of Object.entries(s.store.labels)) if (/^‎/.test(l.name || "")) delete s.store.labels[id]; // built-in lists, not labels
  s.flush = () => {
    if (!s.dirty && !s.mediaDirty) return;
    s.dirty = false;
    // A removed number's folder is gone; never let a late save crash the whole server.
    if (s.stopped && !fs.existsSync(dir)) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(storeFile, JSON.stringify(s.store));
      if (s.mediaDirty) {
        s.mediaDirty = false;
        const ids = Object.keys(s.media);
        if (ids.length > 20000) for (const id of ids.slice(0, ids.length - 20000)) delete s.media[id];
        fs.writeFileSync(mediaFile, JSON.stringify(s.media, BufferJSON.replacer));
      }
    } catch (e) {
      console.warn("[" + s.id + "] save failed:", e?.message || e);
    }
  };
  s.timer = setInterval(s.flush, 10_000);
  // Unlinking (from the CRM or from the phone) also clears this number's saved chats, so nothing stays visible.
  s.wipe = () => {
    s.store.chats = {}; s.store.msgs = {}; s.store.names = {}; s.store.lid = {};
    s.store.labels = {}; s.store.chatLabels = {}; s.store.labelsSynced = false; s.store.backfilled = {};
    s.media = {}; s.mediaDirty = true;
    fs.rmSync(mediaDir, { recursive: true, force: true });
    s.backfill.running = false;
    s.dirty = true;
    s.flush();
  };

  const canon = (jid) => {
    if (!jid) return jid;
    const j = jidNormalizedUser(jid);
    return j.endsWith("@lid") && s.store.lid[j] ? s.store.lid[j] : j;
  };
  const learnLid = (key) => {
    const alt = key?.senderPn || key?.remoteJidAlt || key?.participantPn;
    // Through mapLid so a chat already filed under the hidden id moves to the number too (it used to only note it).
    if (key?.remoteJid?.endsWith("@lid") && alt) mapLid(key.remoteJid, alt);
  };
  /** Move everything filed under a hidden @lid id to the real phone-number id once WhatsApp tells us. */
  const mapLid = (lid, pn) => {
    if (!lid || !pn) return;
    lid = jidNormalizedUser(lid);
    pn = jidNormalizedUser(pn);
    if (!lid.endsWith("@lid") || !pn.endsWith("@s.whatsapp.net") || s.store.lid[lid] === pn) return;
    s.store.lid[lid] = pn;
    const st = s.store;
    if (st.msgs[lid]) {
      const all = [...(st.msgs[pn] || []), ...st.msgs[lid]].filter((m, i, a) => a.findIndex((x) => x.id === m.id) === i).sort((a, b) => a.ts - b.ts);
      st.msgs[pn] = all.slice(-MAX_MSGS);
      delete st.msgs[lid];
    }
    if (st.chats[lid]) {
      const a = st.chats[lid], b = st.chats[pn];
      st.chats[pn] = b && b.ts >= a.ts ? { ...b, unread: (b.unread || 0) + (a.unread || 0), tags: [...new Set([...(b.tags || []), ...(a.tags || [])])] }
        : { ...a, jid: pn, unread: (a.unread || 0) + (b?.unread || 0), tags: [...new Set([...(a.tags || []), ...(b?.tags || [])])] };
      delete st.chats[lid];
    }
    if (st.names[lid] && !st.names[pn]) st.names[pn] = st.names[lid];
    if (st.chatLabels[lid]) {
      st.chatLabels[pn] = [...new Set([...(st.chatLabels[pn] || []), ...st.chatLabels[lid]])];
      delete st.chatLabels[lid];
    }
    s.dirty = true;
  };
  s.mapLid = mapLid;
  /** Ask the library for the phone number behind every chat still filed under @lid. */
  s.resolveLids = async () => {
    const repo = s.sock?.signalRepository?.lidMapping;
    if (!repo) return 0;
    let n = 0;
    for (const jid of [...new Set([...Object.keys(s.store.chats), ...Object.keys(s.store.chatLabels)])].filter((j) => j.endsWith("@lid"))) {
      const pn = await repo.getPNForLID(jid).catch(() => null);
      if (pn) { mapLid(jid, pn); n++; }
    }
    return n;
  };

  /**
   * Messages we sent, kept so WhatsApp's «retry» requests can be answered (client 2026-11-28: campaign messages
   * showed as sent but never arrived). A phone that has no encryption session with us yet asks for the message
   * again; without getMessage the library has nothing to resend and the message is lost.
   */
  s.sent = new Map();
  s.ingest = (m, notify) => {
    if (!m?.key) return;
    if (m.key.fromMe && m.key.id && m.message) {
      s.sent.set(m.key.id, m.message);
      if (s.sent.size > 3000) s.sent.delete(s.sent.keys().next().value);
    }
    learnLid(m.key);
    const jid = canon(m.key?.remoteJid);
    if (skip(jid)) return;
    const text = textOf(m);
    if (text == null) return;
    const ts = Number(m.messageTimestamp || 0) * 1000 || Date.now();
    const list = (s.store.msgs[jid] ||= []);
    if (list.some((x) => x.id === m.key.id)) return;
    const media = mediaOf(m);
    if (media) {
      s.media[m.key.id] = { key: m.key, message: m.message, messageTimestamp: m.messageTimestamp };
      s.mediaDirty = true;
    }
    list.push({ id: m.key.id, fromMe: !!m.key.fromMe, text, ts, ...(media ? { media } : {}) });
    list.sort((a, b) => a.ts - b.ts);
    if (list.length > MAX_MSGS) list.splice(0, list.length - MAX_MSGS);
    const c = (s.store.chats[jid] ||= { jid, unread: 0, ts: 0, tags: [] });
    if (ts >= c.ts) Object.assign(c, { ts, last: text, lastFromMe: !!m.key.fromMe });
    if (notify && !m.key.fromMe) c.unread = (c.unread || 0) + 1;
    if (m.pushName && !m.key.fromMe && !s.store.names[jid]) s.store.names[jid] = m.pushName;
    s.dirty = true;
  };

  s.connect = async () => {
    if (s.stopped) return;
    const { state: auth, saveCreds } = await useMultiFileAuthState(path.join(dir, "auth"));
    const version = await waVersion();
    const sock = makeWASocket({
      auth, version, logger: log,
      // "Desktop" identities (Mac OS / Windows) get refused by WhatsApp with 428 on this library version, so keep the default.
      browser: Browsers.appropriate("Bin Slmah CRM"),
      syncFullHistory: true, markOnlineOnConnect: false, printQRInTerminal: false,
      getMessage: async (key) => s.sent.get(key.id) || s.media[key.id]?.message || undefined,
    });
    s.sock = sock;
    // Raw receipts and server acks for the debug log (who confirmed what, and retry requests).
    sock.ws.on("CB:receipt", (n) => debugPush({ src: s.id, receipt: n?.attrs }));
    sock.ws.on("CB:ack,class:message", (n) => {
      debugPush({ src: s.id, ack: n?.attrs });
      // WhatsApp refused the message (e.g. 463: a first message to this number from a linked device is not allowed).
      if (n?.attrs?.error && n.attrs.id) campAck(n.attrs.id, 0, n.attrs.error);
    });
    // Credential saves run one after another, and shutdown waits for the last one (client 2026-11-11: the number
    // needed a new QR every day — a restart in the middle of a save could leave the link's keys half written).
    let saving = Promise.resolve();
    s.saving = () => saving;
    sock.ev.on("creds.update", () => { saving = saving.then(saveCreds).catch((e) => console.warn("[" + s.id + "] creds save failed:", e?.message || e)); });
    sock.ev.on("connection.update", async (u) => {
      if (u.qr) { s.sawQr = true; Object.assign(s.state, { status: "qr", qr: await QRCode.toDataURL(u.qr, { margin: 1, width: 300 }) }); }
      if (u.connection === "open") {
        s.fails = 0;
        // The same phone must not be linked as two sources (every chat would show twice): a fresh QR link whose number is
        // already open under another source is unlinked at once and the user is told which source has it.
        const meId = jidNormalizedUser(sock.user?.id);
        const twin = s.sawQr && sources.find((x) => x.id !== s.id && sessions.get(x.id)?.state.status === "open" && sessions.get(x.id)?.state.me?.id === meId);
        s.sawQr = false;
        if (twin) {
          s.state.warn = "هذا الجوال مربوط مسبقاً في «" + twin.label + "» — لا يمكن ربطه مرتين. أُلغي هذا الربط.";
          await sock.logout().catch(() => {});
          return;
        }
        s.state.warn = null;
        s.state.lastClose = null;
        Object.assign(s.state, { status: "open", qr: null, since: Date.now(), me: { id: jidNormalizedUser(sock.user?.id), name: sock.user?.name || null } });
        setTimeout(() => s.resolveLids().catch(() => {}), 15_000);
        if (!s.store.labelsSynced) s.syncLabels().catch((e) => console.warn("[" + s.id + "] label sync failed:", e?.message || e));
      }
      if (u.connection === "close") {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        const loggedOut = code === DisconnectReason.loggedOut;
        if (code && !loggedOut && code !== 408) console.warn("[" + s.id + "] connection closed:", code, u.lastDisconnect?.error?.message || "");
        // Shown on the WhatsApp page when linking fails (client 2026-11-11: the QR kept coming back without linking).
        if (code && code !== 408 && code !== 515) s.state.lastClose = { code, msg: String(u.lastDisconnect?.error?.message || "").slice(0, 160), at: Date.now() };
        Object.assign(s.state, { status: loggedOut ? "loggedOut" : "reconnecting", qr: null, since: Date.now(), me: loggedOut ? null : s.state.me });
        if (loggedOut) {
          fs.rmSync(path.join(dir, "auth"), { recursive: true, force: true });
          s.wipe();
        }
        // 408 = the QR codes expired unscanned: not a failure, show a fresh code right away.
        const qrExpired = code === DisconnectReason.timedOut || code === 408;
        s.fails = loggedOut || qrExpired ? 0 : (s.fails || 0) + 1;
        const wait = loggedOut || qrExpired ? 500 : Math.min(60_000, 3000 * 2 ** Math.min(s.fails - 1, 5));
        if (!s.stopped) setTimeout(s.connect, wait);
      }
    });
    sock.ev.on("lid-mapping.update", (m) => mapLid(m.lid, m.pn));
    // WhatsApp Business labels (التصنيفات): definitions and which chats carry them.
    sock.ev.on("labels.edit", (l) => {
      if (!l?.id) return;
      if (l.deleted) {
        delete s.store.labels[l.id];
        for (const j of Object.keys(s.store.chatLabels)) s.store.chatLabels[j] = s.store.chatLabels[j].filter((x) => x !== l.id);
      } else if (!/^‎/.test(l.name || "")) {
        // (names starting with U+200E are WhatsApp's built-in lists — Unread, Favorites, Groups — not labels)
        s.store.labels[l.id] = { id: l.id, name: l.name || "", color: l.color ?? 0 };
      }
      s.dirty = true;
    });
    sock.ev.on("labels.association", ({ association: a, type }) => {
      if (a?.type !== "label_jid" || !a.chatId) return;
      const jid = canon(a.chatId);
      const cur = new Set(s.store.chatLabels[jid] || []);
      if (type === "add") cur.add(a.labelId); else cur.delete(a.labelId);
      s.store.chatLabels[jid] = [...cur];
      s.dirty = true;
    });
    // Hidden numbers (client 2026-11-11: «رقم مخفي» should show the number): contacts that carry both ids, and a retry
    // every 5 minutes for chats still under a hidden id while the phone is linked.
    const fromContacts = (cs) => {
      for (const c of cs || []) {
        if (c?.id?.endsWith("@lid") && c.phoneNumber) mapLid(c.id, c.phoneNumber);
        else if (c?.lid && c?.id?.endsWith("@s.whatsapp.net")) mapLid(c.lid, c.id);
      }
    };
    sock.ev.on("contacts.upsert", fromContacts);
    sock.ev.on("contacts.update", fromContacts);
    clearInterval(s.lidTimer);
    s.lidTimer = setInterval(() => { if (s.state.status === "open") s.resolveLids().catch(() => {}); }, 5 * 60_000);
    sock.ev.on("messaging-history.status", (st) => {
      if (st.status === "complete") Object.assign(s.state.sync, { done: true, at: Date.now() });
      s.resolveLids().catch(() => {});
    });
    sock.ev.on("messaging-history.set", ({ chats, contacts, messages, lidPnMappings, progress }) => {
      for (const m of lidPnMappings || []) mapLid(m.lid, m.pn);
      for (const c of contacts || []) {
        if (c.id?.endsWith("@lid") && c.phoneNumber) mapLid(c.id, c.phoneNumber);
        if (c.lid && c.id?.endsWith("@s.whatsapp.net")) mapLid(c.lid, c.id);
        if (c.id && (c.name || c.notify)) s.store.names[canon(c.id)] = c.name || c.notify;
      }
      if (progress != null) Object.assign(s.state.sync, { progress, at: Date.now(), done: progress >= 100 || s.state.sync.done });
      for (const c of chats || []) {
        const jid = canon(c.id);
        if (skip(jid)) continue;
        const x = (s.store.chats[jid] ||= { jid, unread: 0, ts: 0, tags: [] });
        // The phone's own count (0 when it was read there), not the higher of the two.
        x.unread = typeof c.unreadCount === "number" ? Math.max(0, c.unreadCount) : x.unread || 0;
        if (c.name) s.store.names[jid] = c.name;
      }
      for (const m of messages || []) s.ingest(m, false);
      s.dirty = true;
    });
    sock.ev.on("messages.upsert", ({ messages, type }) => messages.forEach((m) => s.ingest(m, type === "notify")));
    // A chat read on the phone is read here too, and one marked unread there shows unread — like WhatsApp Web
    // (client 2026-11-11). WhatsApp sends the chat's unread count (-1 = marked unread) and «read» receipts of our own.
    sock.ev.on("chats.update", (us) => {
      for (const u of us || []) {
        if (typeof u?.unreadCount !== "number") continue;
        const c = s.store.chats[canon(u.id)];
        if (!c) continue;
        c.unread = u.unreadCount < 0 ? Math.max(1, c.unread || 0) : u.unreadCount;
        s.dirty = true;
      }
    });
    sock.ev.on("messages.update", (us) => {
      for (const { key, update } of us || []) {
        if (key?.fromMe && key.id && update?.status != null) { campAck(key.id, Number(update.status)); debugPush({ src: s.id, upd: key.id, jid: key.remoteJid, status: update.status }); }
        if (!key?.remoteJid || key.fromMe || !(Number(update?.status) >= 4)) continue; // 4 = read, 5 = played
        const c = s.store.chats[canon(key.remoteJid)];
        if (c?.unread) { c.unread = 0; s.dirty = true; }
      }
    });
    const names = (cs) => cs.forEach((c) => c.id && (c.name || c.notify) && (s.store.names[canon(c.id)] = c.name || c.notify));
    sock.ev.on("contacts.upsert", names);
    sock.ev.on("contacts.update", names);
  };
  /**
   * Labels arrive through WhatsApp app-state sync, which only replays everything on a fresh link.
   * For a number linked before labels were stored, reset the sync versions once and pull the full snapshot.
   */
  /**
   * "Pull all conversations": for every chat with at least one stored message, keep asking the phone
   * for 50 older messages until nothing more arrives (= the chat's first message). Chats already
   * finished are remembered in store.backfilled, so a restart resumes where it stopped. One request
   * at a time with a pause between them, to stay gentle with the phone and WhatsApp.
   */
  s.backfill = { running: false, done: 0, total: 0, added: 0, startedAt: null };
  s.runBackfill = async () => {
    if (s.backfill.running) return;
    const st = s.store;
    st.backfilled ||= {};
    const queue = Object.keys(st.msgs).filter((j) => j.endsWith("@s.whatsapp.net") && st.msgs[j]?.length && !st.backfilled[j]);
    Object.assign(s.backfill, { running: true, total: queue.length + Object.keys(st.backfilled).length, done: Object.keys(st.backfilled).length, added: 0, startedAt: Date.now() });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    try {
      for (const jid of queue) {
        for (let round = 0; round < 60 && s.backfill.running; round++) {
          if (s.state.status !== "open") { await sleep(5000); round--; continue; }
          const list = st.msgs[jid] || [];
          if (list.length >= MAX_MSGS) break;
          const before = list.length, oldest = list[0];
          await s.sock.fetchMessageHistory(50, { remoteJid: jid, fromMe: oldest.fromMe, id: oldest.id }, oldest.ts).catch(() => {});
          let grew = 0;
          for (let w = 0; w < 12 && !grew; w++) { await sleep(1000); grew = (st.msgs[jid]?.length || 0) - before; }
          s.backfill.added += Math.max(0, grew);
          if (grew <= 0) break; // reached the start of this chat
          await sleep(1500);
        }
        if (!s.backfill.running) break;
        st.backfilled[jid] = true;
        s.backfill.done++;
        s.dirty = true;
      }
    } finally {
      s.backfill.running = false;
      s.flush();
    }
  };
  s.syncLabels = async () => {
    const sock = s.sock;
    if (!sock?.resyncAppState) return;
    const names = ["critical_block", "critical_unblock_low", "regular_high", "regular_low", "regular"];
    await sock.authState.keys.set({ "app-state-sync-version": Object.fromEntries(names.map((n) => [n, null])) });
    await sock.resyncAppState(names, true);
    s.store.labelsSynced = true;
    s.dirty = true;
  };
  s.stop = async (logout) => {
    s.stopped = true;
    clearInterval(s.timer);
    s.flush();
    if (logout) await s.sock?.logout().catch(() => {});
    else s.sock?.end?.(undefined);
  };
  sessions.set(src.id, s);
  s.connect().catch((e) => Object.assign(s.state, { status: "error", error: String(e?.message || e) }));
  return s;
}
sources.forEach(makeSession);

/* ---------------- auth ---------------- */
const JWKS = createRemoteJWKSet(new URL("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com"));
const staffCache = new Map();
async function staffOf(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer /, "");
  if (!token) return null;
  const { payload } = await jwtVerify(token, JWKS, { issuer: "https://securetoken.google.com/" + PROJECT, audience: PROJECT });
  const uid = payload.sub;
  const hit = staffCache.get(uid);
  if (hit && hit.at > Date.now() - 5 * 60_000) return hit.staff;
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents/staff/${uid}`, {
    headers: { Authorization: "Bearer " + token },
  });
  if (!r.ok) return null;
  const f = (await r.json()).fields || {};
  const perms = f.perms?.mapValue?.fields || {};
  const role = f.role?.stringValue;
  const staff = {
    uid, role, active: f.active?.booleanValue === true,
    mgr: role === "admin" || role === "manager",
    wa: role === "admin" || role === "manager" || perms.whatsapp?.booleanValue !== false, // on by default; the owner can turn it off per employee
  };
  staffCache.set(uid, { at: Date.now(), staff });
  return staff.active ? staff : null;
}
// Employees see only their own linked phone; managers and the owner see every number.
const canSee = (src, who) => who.mgr || src.ownerUid === who.uid;
const canManage = (src, who) => who.mgr || (src.ownerUid && src.ownerUid === who.uid);

/* ---------------- WhatsApp campaigns (client 2026-11-26) ----------------
 * A manager uploads a list of numbers (from Excel) with an image and/or text and picks the sending number.
 * The server sends one message at a time, 20–45 s apart, and after each batch (default 10) waits (default
 * 30 min), so it keeps going with the CRM closed. Numbers not on WhatsApp are skipped; a number is sent to once
 * per campaign. Stored in data/campaigns.json (+ data/campaigns/<id>.img).
 */
const CAMP_FILE = path.join(DATA, "campaigns.json");
const CAMP_DIR = path.join(DATA, "campaigns");
fs.mkdirSync(CAMP_DIR, { recursive: true });
let campaigns = [];
try { campaigns = JSON.parse(fs.readFileSync(CAMP_FILE, "utf8")); } catch { campaigns = []; }
const saveCampaigns = () => fs.writeFileSync(CAMP_FILE, JSON.stringify(campaigns));
// «05xxxxxxxx», «5xxxxxxxx», «+966…», «00966…» → 9665xxxxxxxx@s.whatsapp.net; anything else with 10–15 digits as is.
const toJid = (raw) => {
  let d = String(raw || "").replace(/\D/g, "");
  if (d.startsWith("00")) d = d.slice(2);
  if (d.length === 10 && d.startsWith("05")) d = "966" + d.slice(1);
  else if (d.length === 9 && d.startsWith("5")) d = "966" + d;
  return /^\d{10,15}$/.test(d) ? d + "@s.whatsapp.net" : null;
};
const clampN = (v, lo, hi, def) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : def; };
// Batch size, pause after a batch (minutes) and the gap between messages (seconds), set by the manager.
const campSettings = (b, cur) => {
  const batch = clampN(b.batch, 1, 100, cur.batch ?? 10), pauseMin = clampN(b.pauseMin, 1, 600, cur.pauseMin ?? 30);
  const gapMin = clampN(b.gapMin, 5, 600, cur.gapMin ?? 20), gapMax = Math.max(gapMin, clampN(b.gapMax, 5, 600, cur.gapMax ?? 45));
  return { batch, pauseMin, gapMin, gapMax };
};
// Delivery receipts for campaign messages (client 2026-11-28: «يقول تم الارسال ولاكن ماتم»): WhatsApp's status per
// message, 0 error, 1 pending, 2 reached WhatsApp's server, 3 delivered to the phone, 4 read, 5 played.
// A function declaration so the socket handlers above can call it.
function campAck(id, st, code) {
  for (const c of campaigns) {
    const r = c.recipients.find((x) => x.msgId === id);
    if (!r) continue;
    if (st === 0) { r.status = "failed"; r.error = "رفضها واتساب" + (code ? " (" + code + ")" : ""); }
    else if (st > (r.ack || 0)) { r.ack = st; if (st >= 3) r.deliveredAt = Date.now(); }
    saveCampaigns();
    return;
  }
}
const campPub = (c) => {
  const n = (st) => c.recipients.filter((r) => r.status === st).length;
  const { recipients, ...rest } = c;
  const sent = recipients.filter((r) => r.status === "sent");
  return { ...rest, total: recipients.length, sent: sent.length, failed: n("failed"), invalid: n("invalid"), pending: n("pending"),
    delivered: sent.some((r) => r.ack != null) ? sent.filter((r) => (r.ack || 0) >= 3).length : null, read: sent.filter((r) => (r.ack || 0) >= 4).length,
    recipients: recipients.map((r) => ({ phone: r.phone, name: r.name, status: r.status, at: r.at || null, error: r.error || null, ack: r.ack ?? null })) };
};
let campBusy = false;
setInterval(async () => {
  if (campBusy) return;
  campBusy = true;
  try {
    for (const c of campaigns) {
      const now = Date.now();
      if (c.status !== "running" || (c.nextAt || 0) > now) continue;
      const s = sessions.get(c.source);
      if (!s || s.state.status !== "open") { if (c.note !== "waiting") { c.note = "waiting"; saveCampaigns(); } continue; }
      const r = c.recipients.find((x) => x.status === "pending");
      if (!r) { c.status = "done"; c.doneAt = now; c.note = null; saveCampaigns(); continue; }
      c.note = null;
      const hits = await s.sock.onWhatsApp(r.phone).catch(() => null);
      const hit = Array.isArray(hits) ? hits[0] : null;
      if (hits && !hit?.exists) { r.status = "invalid"; r.at = now; c.nextAt = now + 3000; saveCampaigns(); continue; }
      try {
        const caption = c.text.split("{الاسم}").join(r.name || "").replace(/[ \t]{2,}/g, " ").replace(/ +([،,.!؟])/g, "$1").trim();
        const content = c.image
          ? { image: fs.readFileSync(path.join(CAMP_DIR, c.id + ".img")), mimetype: c.image, caption: caption || undefined }
          : { text: caption };
        const sent = await s.sock.sendMessage(hit?.jid || r.jid, content);
        s.ingest(sent, false);
        r.status = "sent";
        r.msgId = sent?.key?.id || null;
        debugPush({ camp: c.id, to: hit?.jid || r.jid, lid: hit?.lid || null, key: sent?.key, status: sent?.status });
        r.ack = Math.max(r.ack || 0, Number(sent?.status) || 1);
      } catch (e) {
        r.status = "failed";
        r.error = String(e?.message || e).slice(0, 200);
      }
      r.at = now;
      c.inBatch = (c.inBatch || 0) + 1;
      if (c.inBatch >= c.batch) { c.inBatch = 0; c.nextAt = now + c.pauseMin * 60_000; }
      else { const lo = c.gapMin ?? 20, hi = Math.max(lo, c.gapMax ?? 45); c.nextAt = now + (lo + Math.random() * (hi - lo)) * 1000; }
      saveCampaigns();
    }
  } catch (e) {
    console.warn("[campaigns]", e?.message || e);
  } finally {
    campBusy = false;
  }
}, 5000);

/* ---------------- HTTP API ---------------- */
const send = (res, code, body) => {
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
};
const readBody = (req) =>
  new Promise((ok) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      try {
        ok(JSON.parse(b || "{}"));
      } catch {
        ok({});
      }
    });
  });
const pub = (src, who) => {
  const s = sessions.get(src.id);
  const unread = s ? Object.values(s.store.chats).reduce((n, c) => n + (c.unread || 0), 0) : 0;
  return {
    ...src, status: s?.state.status || "stopped", warn: s?.state.warn || null, lastClose: s?.state.lastClose || null, me: s?.state.me || null, since: s?.state.since || null, unread, sync: s?.state.sync || null,
    chats: s ? Object.keys(s.store.chats).length : 0, hidden: s ? Object.keys(s.store.chats).filter((j) => j.endsWith("@lid")).length : 0,
    qr: canManage(src, who) ? s?.state.qr || null : null, canManage: canManage(src, who), backfill: s?.backfill || null,
  };
};

http.createServer(async (req, res) => {
  const origin = req.headers.origin;
  if (origin && ORIGINS.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    // The live CRM (https) calling this server on the same PC: Chrome's private/local network check.
    res.setHeader("Access-Control-Allow-Private-Network", "true");
  }
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  const url = new URL(req.url, "http://x");
  let who;
  try {
    who = await staffOf(req);
  } catch {
    who = null;
  }
  if (!who || !who.wa) return send(res, 401, { error: "unauthorized" });
  const body = req.method === "POST" ? await readBody(req) : {};
  const srcOf = (id) => sources.find((x) => x.id === id);

  try {
    // --- sources ---
    if (url.pathname === "/api/sources" && req.method === "GET") {
      return send(res, 200, { sources: sources.filter((x) => canSee(x, who)).map((x) => pub(x, who)), manager: who.mgr });
    }
    if (url.pathname === "/api/sources" && req.method === "POST") {
      const kind = body.kind === "company" && who.mgr ? "company" : "personal";
      if (kind === "personal" && sources.some((x) => x.kind === "personal" && x.ownerUid === who.uid)) return send(res, 409, { error: "exists" });
      const src = {
        id: (kind === "company" ? "company-" : "staff-") + crypto.randomBytes(4).toString("hex"),
        label: String(body.label || (kind === "company" ? "رقم الشركة" : "رقمي")).slice(0, 60),
        kind, ownerUid: kind === "personal" ? who.uid : null,
        defaultAssignee: kind === "personal" ? who.uid : body.defaultAssignee || null,
        visibility: body.visibility === "team" ? "team" : "private", createdAt: Date.now(),
      };
      sources.push(src);
      saveSources();
      makeSession(src);
      return send(res, 200, { source: pub(src, who) });
    }
    const m = url.pathname.match(/^\/api\/sources\/([\w-]+)\/(update|logout|remove|resolve|backfill|clear)$/);
    if (m && req.method === "POST") {
      const src = srcOf(m[1]);
      if (!src || !canManage(src, who)) return send(res, 403, { error: "forbidden" });
      if (m[2] === "update") {
        if (body.label != null) src.label = String(body.label).slice(0, 60);
        if (who.mgr && body.defaultAssignee !== undefined) src.defaultAssignee = body.defaultAssignee || null;
        if (body.visibility) src.visibility = body.visibility === "team" ? "team" : "private";
        saveSources();
        return send(res, 200, { source: pub(src, who) });
      }
      if (m[2] === "clear") {
        // "تصفير النظام": forget this number's saved chats but stay linked; new messages keep arriving.
        const cs = sessions.get(src.id);
        // Keep the label list itself (WhatsApp Business labels), drop which chats carry them.
        if (cs) { const labels = cs.store.labels; cs.backfill.running = false; cs.wipe(); Object.assign(cs.store, { labels, labelsSynced: true }); cs.dirty = true; cs.flush(); }
        return send(res, 200, { ok: true });
      }
      if (m[2] === "backfill") {
        const bs = sessions.get(src.id);
        if (!bs) return send(res, 404, { error: "no_session" });
        if (body.action === "stop") bs.backfill.running = false;
        else bs.runBackfill().catch((e) => console.warn("[" + src.id + "] backfill:", e?.message || e));
        return send(res, 200, { backfill: bs.backfill });
      }
      if (m[2] === "resolve") return send(res, 200, { resolved: await sessions.get(src.id)?.resolveLids() });
      if (m[2] === "logout") {
        // Unlink the phone and clear its saved chats; the source stays and a new QR appears.
        const s = sessions.get(src.id);
        await s?.sock?.logout().catch(() => {});
        s?.wipe();
        return send(res, 200, { ok: true });
      }
      await sessions.get(src.id)?.stop(true);
      sessions.delete(src.id);
      fs.rmSync(path.join(SESS, src.id), { recursive: true, force: true });
      sources = sources.filter((x) => x.id !== src.id);
      saveSources();
      return send(res, 200, { ok: true });
    }

    // --- inbox ---
    if (url.pathname === "/api/chats") {
      const out = [];
      // The same phone linked as two sources would list every chat twice: show it once (the company number wins).
      const seenPhones = new Set();
      const visible = sources.filter((x) => canSee(x, who)).sort((a, b) => (a.kind === "company" ? 0 : 1) - (b.kind === "company" ? 0 : 1));
      const uniq = visible.filter((x) => {
        const me = sessions.get(x.id)?.state.me?.id;
        if (!me) return true;
        if (seenPhones.has(me)) return false;
        seenPhones.add(me);
        return true;
      });
      for (const src of uniq) {
        const s = sessions.get(src.id);
        if (!s) continue;
        for (const c of Object.values(s.store.chats)) {
          if (!c.ts) continue;
          out.push({
            ...c, tags: c.tags || [], source: src.id, name: s.store.names[c.jid] || null, phone: c.jid.endsWith("@s.whatsapp.net") ? c.jid.split("@")[0] : null,
            labels: (s.store.chatLabels[c.jid] || []).filter((id) => s.store.labels[id]),
          });
        }
        // Labelled chats older than the synced history: no messages here, but the client and their label are still worth listing.
        for (const [jid, ids] of Object.entries(s.store.chatLabels)) {
          const labels = ids.filter((id) => s.store.labels[id]);
          if (!labels.length || s.store.chats[jid]?.ts || skip(jid)) continue;
          out.push({
            jid, unread: 0, ts: 0, tags: [], source: src.id, name: s.store.names[jid] || null,
            phone: jid.endsWith("@s.whatsapp.net") ? jid.split("@")[0] : null, labels, old: true,
          });
        }
      }
      out.sort((a, b) => b.ts - a.ts);
      const labels = uniq.flatMap((x) => Object.values(sessions.get(x.id)?.store.labels || {}).map((l) => ({ ...l, source: x.id })));
      return send(res, 200, { chats: out.slice(0, 3000), labels });
    }
    // --- campaigns (managers only) ---
    if (url.pathname === "/api/campaigns") {
      if (!who.mgr) return send(res, 403, { error: "forbidden" });
      if (req.method === "GET") return send(res, 200, { campaigns: campaigns.slice().reverse().map(campPub) });
      if (req.method === "POST") {
        const csrc = srcOf(body.source);
        if (!csrc) return send(res, 400, { error: "no_source" });
        const text = String(body.text || "").trim().slice(0, 1000);
        let image = null, buf = null;
        if (body.dataUrl) {
          const mm = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/.exec(String(body.dataUrl));
          if (!mm) return send(res, 400, { error: "bad_image" });
          buf = Buffer.from(mm[2], "base64");
          if (buf.length > 8 * 1024 * 1024) return send(res, 413, { error: "too_large" });
          image = mm[1];
        }
        if (!text && !image) return send(res, 400, { error: "empty" });
        const seen = new Set(), recipients = [];
        for (const x of (Array.isArray(body.list) ? body.list : []).slice(0, 5000)) {
          const jid = toJid(x?.phone);
          if (!jid || seen.has(jid)) continue;
          seen.add(jid);
          recipients.push({ jid, phone: jid.split("@")[0], name: String(x?.name || "").trim().slice(0, 60), status: "pending" });
        }
        if (!recipients.length) return send(res, 400, { error: "no_numbers" });
        const c = {
          id: "c" + Date.now().toString(36) + crypto.randomBytes(2).toString("hex"), name: String(body.name || "حملة").trim().slice(0, 80),
          source: csrc.id, sourceLabel: csrc.label, text, image, ...campSettings(body, {}),
          status: "running", createdAt: Date.now(), by: who.uid, nextAt: Date.now(), inBatch: 0, recipients,
        };
        if (buf) fs.writeFileSync(path.join(CAMP_DIR, c.id + ".img"), buf);
        campaigns.push(c);
        saveCampaigns();
        return send(res, 200, { campaign: campPub(c) });
      }
    }
    if (url.pathname === "/api/debug/log") return who.mgr ? send(res, 200, { lines: debugRing }) : send(res, 403, { error: "forbidden" });
    const cs = url.pathname.match(/^\/api\/campaigns\/([\w-]+)\/settings$/);
    if (cs && req.method === "POST") {
      if (!who.mgr) return send(res, 403, { error: "forbidden" });
      const c = campaigns.find((x) => x.id === cs[1]);
      if (!c) return send(res, 404, { error: "not_found" });
      const oldPause = c.pauseMin;
      Object.assign(c, campSettings(body, c));
      // A pause already running is re-timed to the new length; a batch already full ends now.
      if (c.status === "running" && (c.inBatch || 0) === 0 && c.nextAt > Date.now() + 60_000) c.nextAt += (c.pauseMin - oldPause) * 60_000;
      if ((c.inBatch || 0) >= c.batch) { c.inBatch = 0; c.nextAt = Date.now() + c.pauseMin * 60_000; }
      saveCampaigns();
      return send(res, 200, { campaign: campPub(c) });
    }
    // Delete a finished or cancelled campaign from the list, with its image (client 2026-11-29).
    const cd = url.pathname.match(/^\/api\/campaigns\/([\w-]+)\/delete$/);
    if (cd && req.method === "POST") {
      if (!who.mgr) return send(res, 403, { error: "forbidden" });
      const i = campaigns.findIndex((x) => x.id === cd[1]);
      if (i < 0) return send(res, 404, { error: "not_found" });
      if (!["done", "cancelled"].includes(campaigns[i].status)) return send(res, 409, { error: "still_running" });
      const [c] = campaigns.splice(i, 1);
      fs.rmSync(path.join(CAMP_DIR, c.id + ".img"), { force: true });
      saveCampaigns();
      return send(res, 200, { ok: true });
    }
    const cm = url.pathname.match(/^\/api\/campaigns\/([\w-]+)\/(pause|resume|cancel)$/);
    if (cm && req.method === "POST") {
      if (!who.mgr) return send(res, 403, { error: "forbidden" });
      const c = campaigns.find((x) => x.id === cm[1]);
      if (!c) return send(res, 404, { error: "not_found" });
      if (cm[2] === "pause" && c.status === "running") c.status = "paused";
      if (cm[2] === "resume" && c.status === "paused") { c.status = "running"; c.nextAt = Date.now(); c.inBatch = 0; }
      if (cm[2] === "cancel" && ["running", "paused"].includes(c.status)) c.status = "cancelled";
      saveCampaigns();
      return send(res, 200, { campaign: campPub(c) });
    }

    const src = srcOf(url.searchParams.get("source") || body.source);
    if (!src || !canSee(src, who)) return send(res, 404, { error: "no_source" });
    const s = sessions.get(src.id);
    if (url.pathname === "/api/messages") return send(res, 200, { messages: s.store.msgs[url.searchParams.get("jid")] || [] });
    if (url.pathname === "/api/read" && req.method === "POST") {
      const c = s.store.chats[body.jid];
      if (c) c.unread = 0;
      const lastIn = (s.store.msgs[body.jid] || []).filter((x) => !x.fromMe).slice(-1)[0];
      if (lastIn && s.state.status === "open") await s.sock.readMessages([{ remoteJid: body.jid, id: lastIn.id, fromMe: false }]).catch(() => {});
      s.dirty = true;
      return send(res, 200, { ok: true });
    }
    if (url.pathname === "/api/tags" && req.method === "POST") {
      const c = s.store.chats[body.jid];
      if (!c) return send(res, 404, { error: "no_chat" });
      c.tags = [...new Set((Array.isArray(body.tags) ? body.tags : []).map((t) => String(t).trim()).filter(Boolean))].slice(0, 10);
      s.dirty = true;
      return send(res, 200, { ok: true, tags: c.tags });
    }
    if (url.pathname === "/api/older" && req.method === "POST") {
      // Like WhatsApp Web scrolling up: ask the phone for messages older than the oldest one stored.
      // They arrive later through "messaging-history.set" (on-demand sync) and are stored by ingest().
      if (s.state.status !== "open") return send(res, 409, { error: "not_connected" });
      if (!body.jid) return send(res, 400, { error: "missing" });
      const oldest = (s.store.msgs[body.jid] || [])[0];
      // WhatsApp may file the chat under its hidden @lid id; ask under that id when we know it.
      const lid = Object.keys(s.store.lid).find((l) => s.store.lid[l] === body.jid);
      const chatJid = body.jid.endsWith("@lid") ? body.jid : lid && body.useLid ? lid : body.jid;
      await s.sock.fetchMessageHistory(50,
        { remoteJid: chatJid, fromMe: oldest?.fromMe ?? false, id: oldest?.id ?? "" },
        oldest?.ts ?? Date.now());
      return send(res, 200, { ok: true, had: (s.store.msgs[body.jid] || []).length, lid: !!lid });
    }
    if (url.pathname === "/api/label" && req.method === "POST") {
      // Add or remove a WhatsApp Business label on a chat; it changes on the phone too.
      if (s.state.status !== "open") return send(res, 409, { error: "not_connected" });
      if (!body.jid || !s.store.labels[body.labelId]) return send(res, 400, { error: "missing" });
      if (body.on) await s.sock.addChatLabel(body.jid, body.labelId);
      else await s.sock.removeChatLabel(body.jid, body.labelId);
      const cur = new Set(s.store.chatLabels[body.jid] || []);
      if (body.on) cur.add(body.labelId); else cur.delete(body.labelId);
      s.store.chatLabels[body.jid] = [...cur];
      s.dirty = true;
      return send(res, 200, { ok: true, labels: s.store.chatLabels[body.jid] });
    }
    if (url.pathname === "/api/media") {
      // The file of a media message (voice note, image, video, document), downloaded from WhatsApp once and cached on disk.
      const id = String(url.searchParams.get("id") || "");
      const raw = s.media[id];
      if (!raw || !/^[\w-]+$/.test(id)) return send(res, 404, { error: "no_media" });
      const meta = mediaOf(raw) || { mime: "application/octet-stream" };
      const file = path.join(s.mediaDir, id);
      let buf = fs.existsSync(file) ? fs.readFileSync(file) : null;
      if (!buf) {
        if (s.state.status !== "open") return send(res, 409, { error: "not_connected" });
        buf = await downloadMediaMessage(raw, "buffer", {}, { logger: pino({ level: "silent" }), reuploadRequest: s.sock.updateMediaMessage });
        fs.mkdirSync(s.mediaDir, { recursive: true });
        fs.writeFileSync(file, buf);
      }
      res.writeHead(200, { "Content-Type": meta.mime.split(";")[0], "Content-Length": buf.length, "Cache-Control": "private, max-age=86400" });
      return res.end(buf);
    }
    if (url.pathname === "/api/send-media" && req.method === "POST") {
      // A file from the CRM as a data URL: image/video (with caption), voice note (recorded in the browser), or any document.
      if (s.state.status !== "open") return send(res, 409, { error: "not_connected" });
      // Either a data URL from the browser, or an https link (e.g. a property photo) that the server fetches itself.
      let buf, mime;
      if (/^https:\/\//.test(String(body.url || ""))) {
        const r = await fetch(body.url, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
        if (!r || !r.ok) return send(res, 400, { error: "fetch_failed" });
        buf = Buffer.from(await r.arrayBuffer());
        mime = (r.headers.get("content-type") || "application/octet-stream").split(";")[0].trim();
        if (mime === "application/octet-stream" && /\.(jpe?g|png|webp)(\?|$)/i.test(body.url)) mime = "image/" + RegExp.$1.toLowerCase().replace("jpg", "jpeg");
      } else {
        const m = /^data:([\w.+-]+\/[\w.+-]+)(?:;[^,;]+)*;base64,(.+)$/.exec(String(body.dataUrl || ""));
        if (!m) return send(res, 400, { error: "missing" });
        buf = Buffer.from(m[2], "base64");
        mime = m[1];
      }
      if (!body.jid) return send(res, 400, { error: "missing" });
      if (buf.length > 16 * 1024 * 1024) return send(res, 413, { error: "too_large" });
      const caption = String(body.caption || "").slice(0, 1000) || undefined;
      let content;
      if (body.voice) {
        if (!/ogg/.test(mime)) buf = await toOggOpus(buf);
        content = { audio: buf, mimetype: "audio/ogg; codecs=opus", ptt: true, seconds: await durationOf(buf) };
      } else if (/^image\/(png|jpeg|webp)$/.test(mime)) content = { image: buf, mimetype: mime, caption };
      else if (/^video\//.test(mime)) content = { video: buf, mimetype: mime, caption };
      else if (/^audio\//.test(mime)) content = { audio: buf, mimetype: mime };
      else content = { document: buf, mimetype: mime, fileName: String(body.fileName || "ملف").slice(0, 200), caption };
      const sent = await s.sock.sendMessage(body.jid, content);
      s.ingest(sent, false);
      // Keep our own copy so the sent file plays/opens at once without downloading it back.
      if (sent?.key?.id) {
        fs.mkdirSync(s.mediaDir, { recursive: true });
        fs.writeFileSync(path.join(s.mediaDir, sent.key.id), buf);
      }
      return send(res, 200, { ok: true });
    }
    if (url.pathname === "/api/send" && req.method === "POST") {
      if (s.state.status !== "open") return send(res, 409, { error: "not_connected" });
      const text = String(body.text || "").trim();
      if (!body.jid || !text) return send(res, 400, { error: "missing" });
      const linkPreview = await trackedPreview(text);
      const sent = await s.sock.sendMessage(body.jid, linkPreview ? { text, linkPreview } : { text });
      s.ingest(sent, false);
      return send(res, 200, { ok: true });
    }
    return send(res, 404, { error: "not_found" });
  } catch (e) {
    return send(res, 500, { error: String(e?.message || e) });
  }
}).listen(PORT, () => console.log("WhatsApp server on http://localhost:" + PORT + " for project " + PROJECT + " — " + sources.length + " source(s)"));

// On a restart (Railway sends SIGTERM): no reconnects, finish saving the link's keys, close the sockets without
// logging out, then exit — at most 5 s.
let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(0), 5000).unref();
  for (const s of sessions.values()) { s.stopped = true; s.flush(); }
  await Promise.all([...sessions.values()].map((s) => s.saving?.()));
  for (const s of sessions.values()) { try { s.sock?.end?.(undefined); } catch { /* already closed */ } }
  await new Promise((r) => setTimeout(r, 500));
  await Promise.all([...sessions.values()].map((s) => s.saving?.()));
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
