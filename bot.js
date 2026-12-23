// ==========================================
// bot.js — MOTOR WHATSAPP (BAILEYS) SOLO TRANSPORTE
// Conexión, recepción de mensajes, descarga de capturas y envío de respuestas.
// NO toca la base de datos, NO llama a la IA: todo eso lo resuelve server.js
// mediante endpoints internos protegidos con la cabecera x-internal-key.
// ==========================================
const fs = require('fs');
const path = require('path');
const pino = require('pino');
const QRCode = require('qrcode');

const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  downloadMediaMessage
} = require('@whiskeysockets/baileys');

const waSessions = new Map();

let INTERNAL_BASE_URL = 'http://127.0.0.1:3000';
let INTERNAL_KEY = '';
let SESSIONS_DIR = path.join(__dirname, 'baileys_sessions');

async function internalPost(ruta, payload) {
  const intentos = 2;
  for (let i = 0; i < intentos; i++) {
    try {
      const resp = await fetch(INTERNAL_BASE_URL + ruta, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-internal-key': INTERNAL_KEY },
        body: JSON.stringify(payload)
      });
      const data = await resp.json().catch(function() { return {}; });
      if (!resp.ok) {
        console.error('⚠️ Endpoint interno ' + ruta + ' respondió ' + resp.status + ':', data.error || '');
        return null;
      }
      return data;
    } catch (err) {
      if (i === intentos - 1) {
        console.error('⚠️ No se pudo llamar a ' + ruta + ':', err.message);
        return null;
      }
      await new Promise(function(r) { setTimeout(r, 1500); });
    }
  }
  return null;
}

function reportarEstado(sessionKey, ownerId, status, extra) {
  return internalPost('/internal/wa/status', Object.assign({
    sessionKey: sessionKey,
    ownerId: ownerId,
    status: status
  }, extra || {}));
}

async function startWhatsAppSession(sessionKey, ownerId) {
  const keyReal = sessionKey;
  const ownerReal = ownerId;

  const prev = waSessions.get(keyReal);
  if (prev && prev.sock) {
    try { prev.sock.end(); } catch (_) {}
  }
  waSessions.set(keyReal, { sock: null, status: 'connecting', qr: null });

  const sessionFolder = path.join(SESSIONS_DIR, keyReal);
  fs.mkdirSync(sessionFolder, { recursive: true });

  await reportarEstado(keyReal, ownerReal, 'connecting');

  try {
    const { state, saveCreds } = await useMultiFileAuthState(sessionFolder);
    const { version } = await fetchLatestBaileysVersion().catch(function() {
      return { version: [2, 3000, 1015901307] };
    });

    const sock = makeWASocket({
      version: version,
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['NeonBit Cloud', 'Chrome', '128.0.0.0'],
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      syncFullHistory: false
    });

    waSessions.set(keyReal, { sock: sock, status: 'connecting', qr: null });
    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', async function(update) {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        try {
          const qrDataUrl = await QRCode.toDataURL(qr, { width: 320, margin: 2 });
          waSessions.set(keyReal, { sock: sock, status: 'qr', qr: qrDataUrl });
          await reportarEstado(keyReal, ownerReal, 'qr', { qr: qrDataUrl });
          console.log('📱 QR generado correctamente para:', keyReal);
        } catch (errQr) {
          console.error('❌ Error generando imagen QR:', errQr.message);
        }
      }

      if (connection === 'open') {
        const rawJid = sock.user?.id || '';
        const phone = rawJid.split(':')[0].split('@')[0];
        waSessions.set(keyReal, { sock: sock, status: 'connected', qr: null });
        await reportarEstado(keyReal, ownerReal, 'connected', { phone: phone });
        console.log('✅ WhatsApp conectado en ' + keyReal + ' (' + phone + ')');
      }

      if (connection === 'close') {
        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const msgClose = lastDisconnect?.error?.message || '';
        console.warn('⚠️ WhatsApp cerrado [' + keyReal + '] | Código:', statusCode, msgClose);

        const loggedOut = statusCode === DisconnectReason.loggedOut || statusCode === 401;
        if (loggedOut) {
          waSessions.delete(keyReal);
          try { fs.rmSync(sessionFolder, { recursive: true, force: true }); } catch (_) {}
          await reportarEstado(keyReal, ownerReal, 'disconnected');
        } else {
          waSessions.set(keyReal, { sock: null, status: 'connecting', qr: null });
          await reportarEstado(keyReal, ownerReal, 'connecting');
          const delayReconex = (statusCode === 515 || statusCode === DisconnectReason.restartRequired) ? 1000 : 4000;
          setTimeout(function() { startWhatsAppSession(keyReal, ownerReal); }, delayReconex);
        }
      }
    });

    const mensajesWsProcesados = new Set();

    sock.ev.on('messages.upsert', async function(m) {
      if (m.type !== 'notify') return;
      for (const msg of m.messages) {
        try {
          if (!msg.message || msg.key.fromMe) continue;
          const msgId = msg.key.id || '';
          if (msgId && mensajesWsProcesados.has(msgId)) continue;
          if (msgId) {
            mensajesWsProcesados.add(msgId);
            if (mensajesWsProcesados.size > 1000) {
              const primero = mensajesWsProcesados.values().next().value;
              mensajesWsProcesados.delete(primero);
            }
          }

          const remoteJid = msg.key.remoteJid || '';
          if (!remoteJid || remoteJid.endsWith('@g.us') || remoteJid === 'status@broadcast') continue;

          const senderName = msg.pushName || remoteJid.split('@')[0];
          const cleanPhone = remoteJid.split('@')[0];

          const textBody =
            msg.message.conversation ||
            msg.message.extendedTextMessage?.text ||
            msg.message.imageMessage?.caption ||
            '';

          if (msg.message.imageMessage) {
            const bufferImg = await downloadMediaMessage(msg, 'buffer', {});
            const mimeImg = msg.message.imageMessage.mimetype || 'image/jpeg';
            const base64Img = 'data:' + mimeImg + ';base64,' + bufferImg.toString('base64');

            const resImg = await internalPost('/internal/wa/incoming-image', {
              ownerId: ownerReal,
              sessionKey: keyReal,
              remoteJid: remoteJid,
              senderName: senderName,
              cleanPhone: cleanPhone,
              imageBase64: base64Img,
              mimeType: mimeImg,
              caption: textBody || ''
            });

            for (const respuesta of (resImg && resImg.replies) || []) {
              try {
                await sock.sendMessage(remoteJid, { text: respuesta });
              } catch (errSend) {
                console.error('⚠️ Error enviando respuesta de comprobante:', errSend.message);
              }
            }
            continue;
          }

          if (textBody.trim()) {
            const resTxt = await internalPost('/internal/wa/incoming-text', {
              ownerId: ownerReal,
              sessionKey: keyReal,
              remoteJid: remoteJid,
              senderName: senderName,
              cleanPhone: cleanPhone,
              text: textBody
            });

            for (const respuesta of (resTxt && resTxt.replies) || []) {
              try {
                await sock.sendMessage(remoteJid, { text: respuesta });
              } catch (errSend) {
                console.error('⚠️ Error enviando respuesta IA:', errSend.message);
              }
            }
          }
        } catch (errMsg) {
          console.error('Error procesando mensaje entrante WS:', errMsg.message);
        }
      }
    });
  } catch (errStart) {
    console.error('❌ Error iniciando Baileys [' + keyReal + ']:', errStart);
    waSessions.set(keyReal, { sock: null, status: 'disconnected', qr: null });
    await reportarEstado(keyReal, ownerReal, 'disconnected');
  }
}

async function restoreSavedWhatsAppSessions() {
  const res = await internalPost('/internal/wa/sessions-to-restore', {});
  const accounts = (res && res.accounts) || [];
  for (const acc of accounts) {
    const sessionPath = path.join(SESSIONS_DIR, acc.session_key);
    if (fs.existsSync(sessionPath)) {
      startWhatsAppSession(acc.session_key, acc.owner_id).catch(function() {});
    }
  }
}

function init(opciones) {
  const o = opciones || {};
  const port = o.port || process.env.PORT || 3000;
  INTERNAL_BASE_URL = o.baseUrl || ('http://127.0.0.1:' + port);
  INTERNAL_KEY = o.internalKey || '';
  SESSIONS_DIR = o.sessionsDir || SESSIONS_DIR;
  if (!INTERNAL_KEY) {
    console.warn('⚠️ bot.js arrancó sin INTERNAL_API_KEY: los endpoints internos rechazarán las llamadas.');
  }
  console.log('🔌 Motor WhatsApp listo, backend interno en ' + INTERNAL_BASE_URL);
}

function getSessions() {
  return waSessions;
}

function getSessionStatus(sessionKey) {
  const live = waSessions.get(sessionKey);
  return live ? live.status : null;
}

function firstConnectedKey() {
  for (const [k, v] of waSessions.entries()) {
    if (v && v.status === 'connected' && v.sock) return k;
  }
  return null;
}

async function sendText(sessionKey, jid, text) {
  const live = waSessions.get(sessionKey);
  if (!live || live.status !== 'connected' || !live.sock) {
    throw new Error('La línea de WhatsApp no está conectada.');
  }
  await live.sock.sendMessage(jid, { text: text });
}

async function logoutSession(sessionKey) {
  const live = waSessions.get(sessionKey);
  if (live && live.sock) {
    try { await live.sock.logout(); } catch (_) {}
  }
  waSessions.delete(sessionKey);
}

module.exports = {
  init: init,
  startSession: startWhatsAppSession,
  restoreSessions: restoreSavedWhatsAppSessions,
  getSessions: getSessions,
  getSessionStatus: getSessionStatus,
  firstConnectedKey: firstConnectedKey,
  sendText: sendText,
  logoutSession: logoutSession
};
