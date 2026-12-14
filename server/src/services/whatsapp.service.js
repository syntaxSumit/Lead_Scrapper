const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const QRCode = require('qrcode');
const path = require('path');
const fs = require('fs');

const AUTH_BASE_DIR = path.join(__dirname, '..', '..', 'whatsapp-auth');

// Per-user sessions keyed by validated String(userId)
const sessions = new Map();

function sanitizeUserId(userId) {
  const id = String(userId || '').trim();
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
    throw new Error('Invalid user session id');
  }
  return id;
}

function getOrCreateSession(userId) {
  const key = sanitizeUserId(userId);
  if (!sessions.has(key)) {
    sessions.set(key, {
      userId: key,
      authDir: path.join(AUTH_BASE_DIR, key),
      sock: null,
      currentQR: null,
      connected: false,
      phoneNumber: null,
      connecting: false,
      manualDisconnect: false,
      reconnectTimer: null,
      connectTimer: null,
      connectGen: 0,
    });
  }
  return sessions.get(key);
}

function clearConnectTimer(session) {
  if (session.connectTimer) {
    clearTimeout(session.connectTimer);
    session.connectTimer = null;
  }
}

function cleanupSocket(session) {
  clearConnectTimer(session);
  if (session.reconnectTimer) {
    clearTimeout(session.reconnectTimer);
    session.reconnectTimer = null;
  }
  if (session.sock) {
    try {
      session.sock.ev?.removeAllListeners();
      session.sock.end?.();
    } catch {
      // ignore socket teardown errors
    }
    session.sock = null;
  }
}

async function startSession(userId) {
  const session = getOrCreateSession(userId);
  if (session.connected || session.connecting) return;

  const gen = (session.connectGen = (session.connectGen || 0) + 1);
  session.connecting = true;
  session.manualDisconnect = false;
  cleanupSocket(session);

  try {
    fs.mkdirSync(session.authDir, { recursive: true });
    const { state, saveCreds } = await useMultiFileAuthState(session.authDir);
    if (session.manualDisconnect || session.connectGen !== gen) {
      if (session.connectGen === gen) session.connecting = false;
      return;
    }

    const { version } = await fetchLatestBaileysVersion();
    if (session.manualDisconnect || session.connectGen !== gen) {
      if (session.connectGen === gen) session.connecting = false;
      return;
    }

    const sock = makeWASocket({
      version,
      auth: state,
      printQRInTerminal: false,
      // shortcut: no message history sync needed; we only send outbound
      syncFullHistory: false,
    });
    session.sock = sock;

    // Reset connecting flag if handshake stalls without emitting qr/open/close
    session.connectTimer = setTimeout(() => {
      session.connectTimer = null;
      if (session.sock === sock && session.connecting && !session.connected && !session.currentQR) {
        session.connecting = false;
        cleanupSocket(session);
      }
    }, 30000);
    if (typeof session.connectTimer.unref === 'function') session.connectTimer.unref();

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      if (session.sock !== sock) return;
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        clearConnectTimer(session);
        QRCode.toDataURL(qr, { margin: 2, width: 280 }).then(url => {
          if (session.sock === sock && !session.connected) {
            session.currentQR = url;
          }
        }).catch(() => {});
      }

      if (connection === 'open') {
        clearConnectTimer(session);
        session.connected = true;
        session.connecting = false;
        session.currentQR = null;
        session.phoneNumber = sock.user?.id?.split(':')[0] || sock.user?.id?.split('@')[0] || null;
        console.log(`[whatsapp:${session.userId}] Connected as`, session.phoneNumber);
      }

      if (connection === 'close') {
        clearConnectTimer(session);
        session.connected = false;
        session.connecting = false;
        session.currentQR = null;
        session.phoneNumber = null;

        const statusCode = lastDisconnect?.error?.output?.statusCode;
        const shouldReconnect = !session.manualDisconnect && statusCode !== DisconnectReason.loggedOut;

        cleanupSocket(session);

        if (shouldReconnect) {
          console.log(`[whatsapp:${session.userId}] Reconnecting...`);
          session.reconnectTimer = setTimeout(() => {
            session.reconnectTimer = null;
            if (!session.manualDisconnect) {
              startSession(session.userId).catch(() => {});
            }
          }, 3000);
        } else {
          if (statusCode === DisconnectReason.loggedOut) {
            try {
              fs.rmSync(session.authDir, { recursive: true, force: true });
            } catch {
              // ignore auth directory cleanup error
            }
          }
          console.log(`[whatsapp:${session.userId}] Logged out, session cleared`);
        }
      }
    });
  } catch (err) {
    if (session.connectGen === gen) {
      session.connecting = false;
      cleanupSocket(session);
    }
    console.error(`[whatsapp:${session?.userId}] Session start error:`, err.message);
    throw err;
  }
}

function getStatus(userId) {
  if (!userId) return { connected: false, qr: null, phoneNumber: null, connecting: false };
  const key = sanitizeUserId(userId);
  const s = sessions.get(key);
  if (!s) return { connected: false, qr: null, phoneNumber: null, connecting: false };
  return {
    connected: s.connected,
    qr: s.currentQR,
    phoneNumber: s.phoneNumber,
    connecting: s.connecting,
  };
}

/**
 * Normalize Indian or international phone number to WhatsApp JID format.
 * Numbers starting with "+" keep their country code as-is (e.g. "+1 415 555 1234", "+65 6123 4567").
 * Bare 10-digit numbers without "+" default to India (+91) for backward compatibility.
 */
function normalizePhone(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  const hasPlus = trimmed.startsWith('+');
  let digits = trimmed.replace(/\D/g, '');

  if (hasPlus) {
    return digits.length >= 8 && digits.length <= 15 ? `${digits}@s.whatsapp.net` : null;
  }
  if (digits.startsWith('00')) {
    digits = digits.slice(2);
    return digits.length >= 8 && digits.length <= 15 ? `${digits}@s.whatsapp.net` : null;
  }
  if (digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = '91' + digits;
  if (digits.length < 10 || digits.length > 15) return null;
  return digits + '@s.whatsapp.net';
}

async function sendMessage(userId, phone, text) {
  const key = sanitizeUserId(userId);
  const session = sessions.get(key);
  if (!session || !session.sock || !session.connected) {
    throw new Error('WhatsApp not connected');
  }
  const jid = normalizePhone(phone);
  if (!jid) throw new Error(`Invalid phone number: ${phone}`);

  let targetJid = jid;
  if (typeof session.sock.onWhatsApp === 'function') {
    try {
      const results = await session.sock.onWhatsApp(jid);
      if (Array.isArray(results)) {
        const match = results[0];
        if (!match || match.exists === false) {
          throw new Error(`Phone number ${phone} is not registered on WhatsApp`);
        }
        if (match.jid) {
          targetJid = match.jid;
        }
      }
    } catch (err) {
      if (/not registered on WhatsApp/i.test(err.message)) {
        throw err;
      }
      // Gracefully fall back to direct send if onWhatsApp lookup errors transiently
    }
  }

  await session.sock.sendMessage(targetJid, { text });
  return { jid: targetJid, sent: true };
}

async function disconnect(userId) {
  const key = sanitizeUserId(userId);
  const session = sessions.get(key);
  if (!session) return;

  session.manualDisconnect = true;
  session.connectGen = (session.connectGen || 0) + 1;
  if (session.sock) {
    await session.sock.logout().catch(() => {});
  }
  cleanupSocket(session);

  session.connected = false;
  session.connecting = false;
  session.currentQR = null;
  session.phoneNumber = null;

  fs.rmSync(session.authDir, { recursive: true, force: true });
}

module.exports = { startSession, getStatus, sendMessage, disconnect, normalizePhone };
