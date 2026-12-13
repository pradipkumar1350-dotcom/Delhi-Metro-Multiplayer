import http from "node:http";
import { randomUUID, randomInt } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";

const PORT = Number(process.env.PORT || 3000);
const HOST = "0.0.0.0";
const MAX_PLAYERS = 10;
const HEARTBEAT_MS = 25_000;
const MAX_MESSAGE_BYTES = 16 * 1024;
const MAX_ROOM_CODE_ATTEMPTS = 100;

const rooms = new Map(); // roomCode -> { code, type, hostId, clients: Map }
const clients = new Map(); // ws -> player
const publicRoom = { code: "PUBLIC", type: "public", hostId: null, clients: new Map() };

function json(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store"
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && (req.url === "/health" || req.url === "/health/")) {
    return json(res, 200, {
      ok: true,
      service: "delhi-metro-multiplayer",
      uptimeSeconds: Math.floor(process.uptime()),
      publicPlayers: publicRoom.clients.size,
      privateRooms: rooms.size,
      timestamp: new Date().toISOString()
    });
  }
  if (req.method === "GET" && req.url === "/") {
    return json(res, 200, { service: "Delhi Metro 3D Multiplayer Server", health: "/health" });
  }
  return json(res, 404, { ok: false, error: "Not found" });
});

const wss = new WebSocketServer({
  server,
  maxPayload: MAX_MESSAGE_BYTES,
  perMessageDeflate: false
});

function send(ws, type, payload = {}) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, ...payload }));
  }
}

function safeBroadcast(room, type, payload, exceptWs = null) {
  for (const ws of room.clients.keys()) {
    if (ws !== exceptWs) send(ws, type, payload);
  }
}

function playerSnapshot(player) {
  return {
    id: player.id,
    name: player.name,
    position: player.state.position,
    rotation: player.state.rotation,
    animation: player.state.animation
  };
}

function roomPlayers(room) {
  return [...room.clients.values()].map(playerSnapshot);
}

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < MAX_ROOM_CODE_ATTEMPTS; attempt++) {
    let code = "";
    for (let i = 0; i < 4; i++) code += chars[randomInt(chars.length)];
    if (!rooms.has(code)) return code;
  }
  throw new Error("Could not allocate a room code");
}

function cleanName(value) {
  if (typeof value !== "string") return "Player";
  const name = value.replace(/[<>\\u0000-\\u001f]/g, "").trim().slice(0, 20);
  return name || "Player";
}

function numberOrZero(v) {
  return Number.isFinite(v) ? Math.max(-1_000_000, Math.min(1_000_000, v)) : 0;
}

function vector3(value) {
  if (!value || typeof value !== "object") return { x: 0, y: 0, z: 0 };
  return { x: numberOrZero(value.x), y: numberOrZero(value.y), z: numberOrZero(value.z) };
}

function cleanState(value) {
  const source = value && typeof value === "object" ? value : {};
  let animation = typeof source.animation === "string" ? source.animation.slice(0, 32) : "idle";
  return {
    position: vector3(source.position),
    rotation: vector3(source.rotation),
    animation
  };
}

function leaveRoom(ws, reason = "left") {
  const player = clients.get(ws);
  if (!player || !player.room) return;
  const room = player.room;
  room.clients.delete(ws);
  player.room = null;

  safeBroadcast(room, "player_left", { playerId: player.id, reason });
  if (room.type === "private" && room.hostId === player.id) {
    const nextHost = room.clients.values().next().value;
    room.hostId = nextHost ? nextHost.id : null;
    if (nextHost) safeBroadcast(room, "host_changed", { hostId: room.hostId });
  }
  safeBroadcast(room, "players", { players: roomPlayers(room), hostId: room.hostId });

  if (room.type === "private" && room.clients.size === 0) {
    rooms.delete(room.code);
  }
}

function enterRoom(ws, room, role) {
  const player = clients.get(ws);
  if (!player) return;
  if (room.clients.size >= MAX_PLAYERS) {
    send(ws, "error", { code: "ROOM_FULL", message: "This room is full (10 players maximum)." });
    return;
  }
  leaveRoom(ws, "switched_room");
  player.room = room;
  player.state = cleanState({});
  room.clients.set(ws, player);
  if (role === "host" || (room.type === "private" && !room.hostId)) room.hostId = player.id;

  send(ws, "joined", {
    playerId: player.id,
    roomCode: room.code,
    roomType: room.type,
    hostId: room.hostId,
    players: roomPlayers(room)
  });
  safeBroadcast(room, "player_joined", { player: playerSnapshot(player) }, ws);
  safeBroadcast(room, "players", { players: roomPlayers(room), hostId: room.hostId }, ws);
}

function handleMessage(ws, raw) {
  let message;
  try {
    message = JSON.parse(raw.toString());
  } catch {
    return send(ws, "error", { code: "BAD_JSON", message: "Message must be valid JSON." });
  }
  if (!message || typeof message.type !== "string") {
    return send(ws, "error", { code: "BAD_MESSAGE", message: "Missing message type." });
  }

  const player = clients.get(ws);
  if (!player) return;

  switch (message.type) {
    case "join_public":
      player.name = cleanName(message.name);
      enterRoom(ws, publicRoom, "player");
      break;

    case "create_room": {
      player.name = cleanName(message.name);
      try {
        const code = makeRoomCode();
        const room = { code, type: "private", hostId: null, clients: new Map() };
        rooms.set(code, room);
        enterRoom(ws, room, "host");
      } catch (error) {
        send(ws, "error", { code: "ROOM_CREATE_FAILED", message: error.message });
      }
      break;
    }

    case "join_room": {
      player.name = cleanName(message.name);
      const code = typeof message.code === "string" ? message.code.trim().toUpperCase() : "";
      if (!/^[A-HJ-NP-Z2-9]{4}$/.test(code)) {
        return send(ws, "error", { code: "INVALID_ROOM_CODE", message: "Enter a valid 4-character room code." });
      }
      const room = rooms.get(code);
      if (!room) return send(ws, "error", { code: "ROOM_NOT_FOUND", message: "Room not found. Check the code or ask the host to create it again." });
      enterRoom(ws, room, "player");
      break;
    }

    case "state": {
      if (!player.room) return;
      player.state = cleanState(message.state);
      safeBroadcast(player.room, "state", { player: playerSnapshot(player) }, ws);
      break;
    }

    case "leave_room":
      leaveRoom(ws);
      send(ws, "left");
      break;

    case "ping":
      send(ws, "pong", { at: Date.now() });
      break;

    default:
      send(ws, "error", { code: "UNKNOWN_MESSAGE", message: `Unsupported message type: ${message.type}` });
  }
}

wss.on("connection", (ws) => {
  const player = {
    id: randomUUID(),
    name: "Player",
    room: null,
    state: cleanState({}),
    isAlive: true
  };
  clients.set(ws, player);

  send(ws, "connected", {
    playerId: player.id,
    protocol: 1,
    maxPlayers: MAX_PLAYERS,
    heartbeatMs: HEARTBEAT_MS
  });

  ws.on("pong", () => { player.isAlive = true; });
  ws.on("message", (data) => {
    try {
      handleMessage(ws, data);
    } catch (error) {
      console.error("Message handling error:", error);
      send(ws, "error", { code: "SERVER_ERROR", message: "The server could not process that message." });
    }
  });
  ws.on("error", (error) => console.error("WebSocket error:", error.message));
  ws.on("close", () => {
    leaveRoom(ws, "disconnected");
    clients.delete(ws);
  });
});

const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    const player = clients.get(ws);
    if (!player) continue;
    if (!player.isAlive) {
      ws.terminate();
      continue;
    }
    player.isAlive = false;
    ws.ping();
  }
}, HEARTBEAT_MS);

function shutdown(signal) {
  console.log(`${signal} received; closing multiplayer server...`);
  clearInterval(heartbeat);
  for (const ws of wss.clients) {
    try { ws.close(1001, "Server shutting down"); } catch {}
  }
  wss.close(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(1), 8_000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
process.on("uncaughtException", (error) => {
  console.error("Uncaught exception:", error);
  shutdown("uncaughtException");
});
process.on("unhandledRejection", (error) => {
  console.error("Unhandled rejection:", error);
});

server.on("error", (error) => {
  console.error("HTTP server error:", error);
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`Delhi Metro multiplayer server listening on ${HOST}:${PORT}`);
});
