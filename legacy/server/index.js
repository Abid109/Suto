'use strict';
/**
 * Sotto relay server.
 * Stores only public keys, wrapped (encrypted) room keys and ciphertext.
 * It never sees plaintext messages, voice notes or room keys.
 */
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const MAX_MESSAGES_PER_ROOM = 2000;

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---------- persistence ----------
let db = { users: {}, rooms: {}, messages: {} };
try {
  db = { ...db, ...JSON.parse(fs.readFileSync(DB_FILE, 'utf8')) };
} catch { /* first run */ }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = DB_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(db), (err) => {
      if (!err) fs.rename(tmp, DB_FILE, () => {});
    });
  }, 300);
}

// ---------- helpers ----------
const rid = (p) => p + crypto.randomBytes(8).toString('hex');
const publicUser = (u) => ({
  id: u.id, handle: u.handle, displayName: u.displayName,
  ecdhPublicKey: u.ecdhPublicKey, ecdsaPublicKey: u.ecdsaPublicKey, fingerprint: u.fingerprint,
});
const roomView = (r) => ({
  ...r,
  members: r.memberIds.map((id) => db.users[id]).filter(Boolean).map(publicUser),
});
const isMember = (room, userId) => !!room && room.memberIds.includes(userId);

const sockets = new Map(); // userId -> Set<ws>
const activeCalls = {};    // roomId -> { roomId, mode, startedBy, participantIds, startedAt }

function sendTo(userId, payload) {
  const set = sockets.get(userId);
  if (!set) return;
  const data = JSON.stringify(payload);
  for (const ws of set) if (ws.readyState === 1) ws.send(data);
}
function broadcastRoom(room, payload, exceptUserId) {
  for (const id of room.memberIds) if (id !== exceptUserId) sendTo(id, payload);
}
function pushRoom(room) {
  broadcastRoom(room, { type: 'room:updated', room: roomView(room) });
}

// ---------- tiny rate limiter ----------
const hits = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  const h = (hits.get(key) || []).filter((t) => now - t < windowMs);
  h.push(now);
  hits.set(key, h);
  return h.length > max;
}
setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((t) => now - t < 60000)) hits.delete(k); }, 60000).unref();

// ---------- HTTP API ----------
const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  // Allow the Android app (https://localhost / capacitor://localhost) to call the API.
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  if (req.path.startsWith('/api/') && limited('ip:' + req.ip, 300, 60000)) {
    return res.status(429).json({ error: 'Too many requests' });
  }
  next();
});

app.get('/healthz', (_req, res) => res.json({ ok: true }));

app.post('/api/users/register', (req, res) => {
  const b = req.body || {};
  if (!b.id || !b.displayName || !b.ecdhPublicKey || !b.ecdsaPublicKey || !b.fingerprint) {
    return res.status(400).json({ error: 'Missing fields' });
  }
  const existing = db.users[b.id];
  // A returning user must present the same public keys (stops id takeover).
  if (existing && JSON.stringify(existing.ecdsaPublicKey) !== JSON.stringify(b.ecdsaPublicKey)) {
    return res.status(409).json({ error: 'Identity mismatch' });
  }
  let handle = String(b.handle || b.displayName).toLowerCase().replace(/[^a-z0-9_.-]/g, '').slice(0, 28) || 'user';
  const taken = (h) => Object.values(db.users).some((u) => u.handle === h && u.id !== b.id);
  if (taken(handle)) {
    const base = handle.slice(0, 22);
    do { handle = base + '_' + crypto.randomBytes(2).toString('hex'); } while (taken(handle));
  }
  db.users[b.id] = {
    id: b.id, handle,
    displayName: String(b.displayName).slice(0, 48),
    ecdhPublicKey: b.ecdhPublicKey, ecdsaPublicKey: b.ecdsaPublicKey,
    fingerprint: String(b.fingerprint).slice(0, 32),
    createdAt: existing?.createdAt || b.createdAt || Date.now(),
  };
  save();
  res.json({ user: publicUser(db.users[b.id]) });
});

app.get('/api/users', (req, res) => {
  const exclude = String(req.query.exclude || '');
  res.json({ users: Object.values(db.users).filter((u) => u.id !== exclude).map(publicUser) });
});

app.get('/api/rooms', (req, res) => {
  const userId = String(req.query.userId || '');
  if (!db.users[userId]) return res.status(401).json({ error: 'Unknown user' });
  const rooms = Object.values(db.rooms).filter((r) => isMember(r, userId)).map(roomView);
  const calls = {};
  for (const r of rooms) if (activeCalls[r.id]) calls[r.id] = activeCalls[r.id];
  res.json({ rooms, activeCalls: calls });
});

app.post('/api/rooms', (req, res) => {
  const b = req.body || {};
  const creator = db.users[b.createdBy];
  if (!creator || !['dm', 'group'].includes(b.type)) return res.status(400).json({ error: 'Bad request' });
  const memberIds = [...new Set(b.memberIds || [])].filter((id) => db.users[id]);
  if (!memberIds.includes(creator.id)) memberIds.unshift(creator.id);
  if (b.type === 'dm' && memberIds.length !== 2) return res.status(400).json({ error: 'A DM needs two people' });

  if (b.type === 'dm') {
    const found = Object.values(db.rooms).find(
      (r) => r.type === 'dm' && r.memberIds.length === 2 && memberIds.every((id) => r.memberIds.includes(id))
    );
    if (found) return res.json({ room: roomView(found), existing: true });
  }

  const wrapped = {};
  for (const id of memberIds) if (b.wrappedKeys?.[id]) wrapped[id] = b.wrappedKeys[id];
  const room = {
    id: rid('room_'), type: b.type,
    name: b.type === 'group' ? String(b.name || 'Group').slice(0, 60) : '',
    createdBy: creator.id, memberIds,
    keyVersion: 1, wrappedKeys: { 1: wrapped },
    inviteCode: crypto.randomBytes(6).toString('base64url'),
    createdAt: Date.now(), updatedAt: Date.now(),
  };
  db.rooms[room.id] = room;
  db.messages[room.id] = [];
  save();
  pushRoom(room);
  res.json({ room: roomView(room), existing: false });
});

app.post('/api/rooms/join', (req, res) => {
  const { inviteCode, userId } = req.body || {};
  if (limited('join:' + req.ip, 20, 60000)) return res.status(429).json({ error: 'Too many attempts' });
  const user = db.users[userId];
  const room = Object.values(db.rooms).find((r) => r.inviteCode === inviteCode);
  if (!user || !room || room.type !== 'group') return res.status(404).json({ error: 'Not found' });
  if (!room.memberIds.includes(userId)) {
    room.memberIds.push(userId);
    room.updatedAt = Date.now();
    save();
  }
  pushRoom(room);
  res.json({ room: roomView(room) });
});

app.get('/api/rooms/:id/messages', (req, res) => {
  const room = db.rooms[req.params.id];
  if (!isMember(room, String(req.query.userId || ''))) return res.status(403).json({ error: 'Forbidden' });
  res.json({ messages: db.messages[room.id] || [] });
});

app.use(express.static(path.join(__dirname, '..', 'public')));

// ---------- WebSocket ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 * 1024 });

function endCall(roomId, exceptUserId) {
  const room = db.rooms[roomId];
  delete activeCalls[roomId];
  if (room) broadcastRoom(room, { type: 'call:ended', roomId }, exceptUserId);
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://x');
  const userId = url.searchParams.get('userId');
  if (!userId || !db.users[userId]) return ws.close(4001, 'Unknown user');

  if (!sockets.has(userId)) sockets.set(userId, new Set());
  sockets.get(userId).add(ws);

  ws.on('message', (raw) => {
    let d;
    try { d = JSON.parse(raw.toString()); } catch { return; }
    if (limited('ws:' + userId, 600, 60000)) return;
    const room = d.roomId ? db.rooms[d.roomId] : null;
    if (d.type !== 'auth' && d.roomId && !isMember(room, userId)) return;

    switch (d.type) {
      case 'message:send': {
        const m = d.message;
        const r = m && db.rooms[m.roomId];
        if (!r || !isMember(r, userId) || m.senderId !== userId) return;
        if (!m.ciphertext || !m.iv || !['text', 'voice'].includes(m.kind)) return;
        const msg = {
          id: String(m.id || rid('msg_')), roomId: r.id, senderId: userId, kind: m.kind,
          ciphertext: m.ciphertext, iv: m.iv, signature: m.signature,
          keyVersion: m.keyVersion, createdAt: Date.now(),
          ...(m.kind === 'voice' ? { mimeType: String(m.mimeType || 'audio/webm'), durationMs: Number(m.durationMs) || 0 } : {}),
        };
        const list = (db.messages[r.id] = db.messages[r.id] || []);
        list.push(msg);
        if (list.length > MAX_MESSAGES_PER_ROOM) list.splice(0, list.length - MAX_MESSAGES_PER_ROOM);
        r.updatedAt = msg.createdAt;
        save();
        broadcastRoom(r, { type: 'message:new', message: msg });
        break;
      }
      case 'room:key_request': {
        const requester = db.users[userId];
        broadcastRoom(room, {
          type: 'room:key_request', roomId: room.id, keyVersion: room.keyVersion,
          requester: { id: requester.id, ecdhPublicKey: requester.ecdhPublicKey },
        }, userId);
        break;
      }
      case 'room:key_deliver': {
        const target = d.targetUserId;
        const ver = String(d.keyVersion || room.keyVersion);
        if (!isMember(room, target) || !d.wrappedKeyEntry) return;
        if (d.wrappedKeyEntry.senderId !== userId) return;
        room.wrappedKeys[ver] = room.wrappedKeys[ver] || {};
        if (room.wrappedKeys[ver][target]) return; // never overwrite an existing grant
        room.wrappedKeys[ver][target] = d.wrappedKeyEntry;
        save();
        pushRoom(room);
        break;
      }
      case 'call:start': {
        if (activeCalls[room.id]) return;
        const call = { roomId: room.id, mode: d.mode === 'video' ? 'video' : 'audio', startedBy: userId, participantIds: [userId], startedAt: Date.now() };
        activeCalls[room.id] = call;
        const caller = publicUser(db.users[userId]);
        broadcastRoom(room, { type: 'call:incoming', call, caller }, userId);
        break;
      }
      case 'call:join': {
        const call = activeCalls[room.id];
        if (!call) return;
        const others = call.participantIds.filter((id) => id !== userId);
        if (!call.participantIds.includes(userId)) call.participantIds.push(userId);
        others.forEach((id) => sendTo(id, { type: 'call:participant_joined', roomId: room.id, userId }));
        break;
      }
      case 'call:leave': {
        const call = activeCalls[room.id];
        if (!call) return;
        call.participantIds = call.participantIds.filter((id) => id !== userId);
        call.participantIds.forEach((id) => sendTo(id, { type: 'call:participant_left', roomId: room.id, userId }));
        if (call.participantIds.length === 0) endCall(room.id);
        break;
      }
      case 'call:end': {
        if (activeCalls[room.id]) endCall(room.id, userId);
        break;
      }
      case 'call:decline': {
        const call = activeCalls[room.id];
        if (call && room.type === 'dm' && call.participantIds.length === 1) endCall(room.id, userId);
        break;
      }
      case 'call:offer':
      case 'call:answer':
      case 'call:ice': {
        const call = activeCalls[room.id];
        if (!call || !call.participantIds.includes(userId) || !call.participantIds.includes(d.targetUserId)) return;
        const out = { type: d.type, roomId: room.id, fromUserId: userId };
        if (d.sdp) out.sdp = d.sdp;
        if (d.candidate) out.candidate = d.candidate;
        sendTo(d.targetUserId, out);
        break;
      }
      default: break;
    }
  });

  ws.on('close', () => {
    const set = sockets.get(userId);
    if (set) { set.delete(ws); if (!set.size) sockets.delete(userId); }
    if (sockets.has(userId)) return;
    // Last connection gone: drop the user from any call they were in.
    for (const call of Object.values(activeCalls)) {
      if (!call.participantIds.includes(userId)) continue;
      call.participantIds = call.participantIds.filter((id) => id !== userId);
      call.participantIds.forEach((id) => sendTo(id, { type: 'call:participant_left', roomId: call.roomId, userId }));
      if (call.participantIds.length === 0) endCall(call.roomId);
    }
  });
});

server.listen(PORT, () => console.log(`Sotto relay listening on :${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    try { fs.writeFileSync(DB_FILE, JSON.stringify(db)); } catch {}
    process.exit(0);
  });
}
