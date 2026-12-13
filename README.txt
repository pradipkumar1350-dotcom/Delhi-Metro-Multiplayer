DELHI METRO 3D - MULTIPLAYER SERVER
====================================

Package contents
----------------
- server.js       Node.js HTTP + WebSocket multiplayer server
- package.json    Dependencies and npm start command

REQUIREMENTS
------------
- Node.js 20 or newer
- Render Web Service (or another host supporting persistent WebSockets)

LOCAL TEST
----------
1. Install Node.js 20+.
2. Open a terminal in this folder.
3. Run: npm install
4. Run: npm start
5. Open http://localhost:3000/health
   Expected JSON includes: "ok": true
6. WebSocket URL locally: ws://localhost:3000

RENDER DEPLOYMENT
-----------------
1. Upload server.js and package.json to the root of a GitHub repository.
2. In Render, choose New -> Web Service and connect that repository.
3. Runtime: Node.
4. Build Command: npm install
5. Start Command: npm start
6. Instance type: choose an available plan suitable for your use.
7. No PORT variable is required; Render supplies process.env.PORT.
8. Deploy the service.

After deployment:
- Health URL: https://YOUR-SERVICE.onrender.com/health
- WebSocket URL: wss://YOUR-SERVICE.onrender.com

Replace YOUR-SERVICE with the actual Render service hostname.
Do not add /health to the WebSocket URL.

PROTOCOL (CLIENT INTEGRATION)
-----------------------------
All messages are JSON objects sent over one WebSocket connection.

Server -> client:
- connected:
  { "type":"connected", "playerId":"...", "protocol":1,
    "maxPlayers":10, "heartbeatMs":25000 }
- joined:
  { "type":"joined", "playerId":"...", "roomCode":"PUBLIC or XXXX",
    "roomType":"public or private", "hostId":"...", "players":[...] }
- players:
  { "type":"players", "players":[...], "hostId":"..." }
- player_joined:
  { "type":"player_joined", "player":{...} }
- player_left:
  { "type":"player_left", "playerId":"...", "reason":"..." }
- state:
  { "type":"state", "player":{...} }
- host_changed:
  { "type":"host_changed", "hostId":"..." }
- left:
  { "type":"left" }
- error:
  { "type":"error", "code":"...", "message":"..." }
- pong:
  { "type":"pong", "at":123456789 }

Client -> server:
- Public server:
  { "type":"join_public", "name":"Player name" }
- Host private room:
  { "type":"create_room", "name":"Player name" }
- Join private room:
  { "type":"join_room", "code":"ABCD", "name":"Player name" }
- Send local player transform/state:
  { "type":"state", "state":{
      "position":{"x":0,"y":0,"z":0},
      "rotation":{"x":0,"y":0,"z":0},
      "animation":"idle"
    }}
- Leave current room:
  { "type":"leave_room" }
- Optional application ping:
  { "type":"ping" }

IMPORTANT IMPLEMENTATION NOTES
------------------------------
- The server currently supports up to 10 players in each public/private room.
- Private room codes are four characters (letters/numbers excluding ambiguous characters).
- If a private-room host disconnects, the next connected player becomes host.
- Empty private rooms are removed.
- WebSocket ping/pong heartbeat detects stale connections.
- Position and rotation are validated and broadcast to the other room members.
- This package is a real-time session server; room/player state is held in memory.
  A server restart clears active rooms and disconnects current players. Clients should
  reconnect and rejoin after a restart.
- For production, add authentication, per-player rate limits, origin allowlisting,
  authoritative movement validation, and persistent storage before opening broadly.

SUPABASE
--------
Supabase is not required for live WebSocket position synchronization. This server
does not include a Supabase service-role key or write to your database yet.
The project URL alone is not enough to safely design persistent player saves:
the table schema and intended save/identity flow are needed. Never put a
service-role key in the HTML or a public GitHub repository. If persistence is
added later, keep server-only secrets in Render -> Environment.

GAME HTML INTEGRATION
---------------------
The actual "DELHI METRO 3D.html" file was not included with this package.
Do not paste this server URL into the game until the existing PLAY ON SERVER,
HOST, and JOIN handlers have been inspected and connected to this protocol.
The game integration must map your actual local player object, controls,
animation state, and remote-player rendering without replacing existing systems.

TROUBLESHOOTING
---------------
- Render health check fails: open the Render logs and verify npm install and
  npm start succeeded.
- Browser WebSocket connection fails: use wss:// for the deployed HTTPS site.
- Room not found: the host may have disconnected or the server may have restarted.
- Reconnect after a server restart: create/join a room again; rooms are in-memory.
