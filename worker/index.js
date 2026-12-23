import mapLayout from "../map-layout.json";
import { openBoardModal, submitBoardModal } from "./board-command.js";

// Goldrush Maps Worker v2.5. Keep the source unbundled; Wrangler bundles
// the map layout and renderer dependencies when deploying.

const APPLICATION_ID = "1578962170446745790";
const PUBLIC_KEY = "23e4d167ddd85b64d897519d826b58cd88324fa3968766a65c436d0a6c42b9c4";
const MAP_URL = "https://dajlomibao.github.io/gr_maps/";
const encoder = new TextEncoder();
const MAP_KEYS = [
  "goldrush",
  "dunerush",
  "islandGoldrush",
  "clamTournament"
];
function json(data, status = 200) {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store"
    }
  });
}
function hexToBytes(hex) {
  return Uint8Array.from(
    hex.match(/.{2}/g).map(
      (byte) => parseInt(byte, 16)
    )
  );
}
function generateCode(prefix, length = 16) {
  const bytes = crypto.getRandomValues(
    new Uint8Array(length)
  );
  return prefix + "-" + Array.from(bytes).map((byte) => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
}
async function hashCode(code) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    encoder.encode(code.trim().toUpperCase())
  );
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function supabase(env, path2, method = "GET", body = void 0, prefer = "return=representation") {
  const baseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
  const key = env.SUPABASE_SERVICE_KEY?.trim();
  if (!baseUrl || !key) {
    throw new Error("Database configuration missing");
  }
  const headers = {
    "apikey": key,
    "Content-Type": "application/json",
    "Prefer": prefer
  };
  if (key.startsWith("eyJ")) {
    headers.Authorization = "Bearer " + key;
  }
  const response = await fetch(
    baseUrl + "/rest/v1/" + path2,
    {
      method,
      headers,
      body: body === void 0 ? void 0 : JSON.stringify(body)
    }
  );
  if (!response.ok) {
    console.error("Database error:", response.status);
    throw new Error(
      "Database request failed: HTTP " + response.status
    );
  }
  if (response.status === 204) return null;
  const responseBody = await response.text();
  return responseBody.trim() ? JSON.parse(responseBody) : null;
}
async function findBoard(env, accessCode) {
  if (typeof accessCode !== "string" || !/^GR-[A-F0-9]{32}$/i.test(accessCode.trim())) {
    return null;
  }
  const hash = await hashCode(accessCode);
  const boards = await supabase(
    env,
    "alliance_boards?access_code_hash=eq." + hash + "&select=board_id,board_name,created_at&limit=1"
  );
  return boards[0] || null;
}
async function createBoard(request, env) {
  if (!env.BOARD_CREATE_LIMITER) {
    return json({
      error: "Board creation is not configured"
    }, 503);
  }
  const ip = request.headers.get(
    "CF-Connecting-IP"
  ) || "unknown";
  const { success } = await env.BOARD_CREATE_LIMITER.limit({
    key: ip
  });
  if (!success) {
    return json({
      error: "Too many board creation requests"
    }, 429);
  }
  const body = await request.json();
  const name = typeof body.board_name === "string" ? body.board_name.trim() : "";
  if (!name || name.length > 60) {
    return json({
      error: "Board name must contain 1 to 60 characters"
    }, 400);
  }
  const accessCode = generateCode("GR", 16);
  const ownerKey = generateCode("OWNER", 24);
  const rows = await supabase(
    env,
    "alliance_boards?select=board_id,board_name,created_at",
    "POST",
    {
      board_name: name,
      access_code_hash: await hashCode(accessCode),
      owner_key_hash: await hashCode(ownerKey)
    }
  );
  return json({
    success: true,
    ...rows[0],
    access_code: accessCode,
    owner_key: ownerKey
  }, 201);
}
async function joinBoard(request, env) {
  const { access_code } = await request.json();
  const board = await findBoard(env, access_code);
  if (!board) {
    return json({
      error: "Invalid alliance access code"
    }, 401);
  }
  return json({
    success: true,
    ...board
  });
}
async function loadRows(env, table, filters, columns) {
  const rows = [];
  const pageSize = 500;
  let offset = 0;
  while (true) {
    const page = await supabase(
      env,
      table + "?" + filters + "&select=" + columns + "&order=tile_id.asc&limit=" + pageSize + "&offset=" + offset
    );
    rows.push(...page);
    if (page.length < pageSize) break;
    offset += pageSize;
  }
  return rows;
}
async function loadBoard(request, env) {
  const {
    access_code,
    map_key
  } = await request.json();
  if (!MAP_KEYS.includes(map_key)) {
    return json({
      error: "Invalid map type"
    }, 400);
  }
  const board = await findBoard(env, access_code);
  if (!board) {
    return json({
      error: "Invalid alliance access code"
    }, 401);
  }
  const filters = "board_id=eq." + board.board_id + "&map_key=eq." + map_key;
  const [territories, markerData] = await Promise.all([
    loadRows(
      env,
      "board_territories",
      filters,
      "tile_id,team_id"
    ),
    supabase(
      env,
      "rpc/read_board_markers",
      "POST",
      {
        p_board: board.board_id,
        p_map: map_key
      }
    )
  ]);
  return json({
    success: true,
    board_id: board.board_id,
    board_name: board.board_name,
    map_key,
    territories,
    markers: markerData.markers,
    marker_revision: markerData.revision
  });
}
async function saveTerritoryBatch(request, env) {
  const {
    access_code,
    map_key,
    edits
  } = await request.json();
  if (!MAP_KEYS.includes(map_key)) {
    return json({ error: "Invalid map type" }, 400);
  }
  if (!Array.isArray(edits) || edits.length < 1 || edits.length > 100) {
    return json({ error: "Invalid batch size" }, 400);
  }
  const map2 = mapLayout.maps[map_key];
  const validTiles = new Set(
    map2.tiles.map((tile) => String(tile.id))
  );
  const validTeams = new Set(
    map2.teams.map((team) => team.id)
  );
  const unique = new Map();
  for (const edit of edits) {
    if (!edit || typeof edit.tile_id !== "string" || !validTiles.has(edit.tile_id) || !Number.isInteger(edit.team_id) || !validTeams.has(edit.team_id)) {
      return json({
        error: "Invalid territory edit"
      }, 400);
    }
    unique.set(edit.tile_id, edit.team_id);
  }
  const board = await findBoard(env, access_code);
  if (!board) {
    return json({
      error: "Invalid alliance access code"
    }, 401);
  }
  const timestamp = (new Date()).toISOString();
  const rows = Array.from(
    unique,
    ([tile_id, team_id]) => ({
      board_id: board.board_id,
      map_key,
      tile_id,
      team_id,
      updated_at: timestamp
    })
  );
  await supabase(
    env,
    "board_territories?on_conflict=board_id,map_key,tile_id",
    "POST",
    rows,
    "resolution=merge-duplicates,return=minimal"
  );
  return json({
    success: true,
    board_id: board.board_id,
    map_key,
    saved: rows.length
  });
}
async function saveTerritory(request, env) {
  const {
    access_code,
    map_key,
    tile_id,
    team_id
  } = await request.json();
  if (!MAP_KEYS.includes(map_key)) {
    return json({
      error: "Invalid map type"
    }, 400);
  }
  const map2 = mapLayout.maps[map_key];
  if (typeof tile_id !== "string" && typeof tile_id !== "number") {
    return json({
      error: "Invalid territory ID"
    }, 400);
  }
  const tile = map2.tiles.find(
    (item) => String(item.id) === String(tile_id)
  );
  if (!tile) {
    return json({
      error: "Territory does not exist"
    }, 400);
  }
  if (!Number.isInteger(team_id) || !map2.teams.some((team) => team.id === team_id)) {
    return json({
      error: "Invalid team for this map"
    }, 400);
  }
  const board = await findBoard(env, access_code);
  if (!board) {
    return json({
      error: "Invalid alliance access code"
    }, 401);
  }
  const rows = await supabase(
    env,
    "board_territories?on_conflict=board_id,map_key,tile_id",
    "POST",
    {
      board_id: board.board_id,
      map_key,
      tile_id: String(tile.id),
      team_id,
      updated_at: (new Date()).toISOString()
    },
    "resolution=merge-duplicates,return=representation"
  );
  return json({
    success: true,
    board_id: board.board_id,
    map_key,
    tile_id: String(tile.id),
    team_id,
    updated_at: rows[0].updated_at
  });
}
async function saveMarkers(request, env) {
  const {
    access_code,
    map_key,
    revision,
    markers
  } = await request.json();
  if (!MAP_KEYS.includes(map_key)) {
    return json({
      error: "Invalid map type"
    }, 400);
  }
  if (!Number.isSafeInteger(revision) || revision < 0) {
    return json({
      error: "Invalid marker revision"
    }, 400);
  }
  const map2 = mapLayout.maps[map_key];
  if (!Array.isArray(markers) || markers.length > map2.tiles.length) {
    return json({
      error: "Invalid marker list"
    }, 400);
  }
  const validTiles = new Set(
    map2.tiles.map((tile) => String(tile.id))
  );
  const usedTiles = new Set();
  const priorities = [];
  for (const marker of markers) {
    if (!marker || typeof marker.tile_id !== "string" || !validTiles.has(marker.tile_id) || usedTiles.has(marker.tile_id)) {
      return json({
        error: "Invalid or duplicate marker territory"
      }, 400);
    }
    usedTiles.add(marker.tile_id);
    if (marker.marker_type === "target") {
      if (!Number.isInteger(marker.priority) || marker.priority < 0) {
        return json({
          error: "Invalid target priority"
        }, 400);
      }
      // Priority zero is an unnumbered attack. Only numbered
      // targets participate in the consecutive-priority validation.
      if (marker.priority > 0) {
        priorities.push(marker.priority);
      }
    } else if (marker.marker_type === "red_x") {
      if (marker.priority !== null) {
        return json({
          error: "Red X cannot have a priority"
        }, 400);
      }
    } else {
      return json({
        error: "Invalid marker type"
      }, 400);
    }
  }
  priorities.sort((a2, b2) => a2 - b2);
  if (priorities.some((value, i) => value !== i + 1)) {
    return json({
      error: "Target priorities must be consecutive"
    }, 400);
  }
  const board = await findBoard(env, access_code);
  if (!board) {
    return json({
      error: "Invalid alliance access code"
    }, 401);
  }
  const result = await supabase(
    env,
    "rpc/save_board_markers",
    "POST",
    {
      p_board: board.board_id,
      p_map: map_key,
      p_revision: revision,
      p_markers: markers
    }
  );
  if (result.conflict) {
    return json({
      error: "Another member changed the markers. Try again.",
      conflict: true
    }, 409);
  }
  return json({
    success: true,
    board_id: board.board_id,
    map_key,
    marker_revision: result.revision,
    markers
  });
}
async function healthCheck(env) {
  await supabase(
    env,
    "alliance_boards?select=board_id&limit=1"
  );
  return json({
    status: "online",
    database: "connected",
    application: "Goldrush Maps"
  });
}
async function handleBoardAPI(request, env, path2, guest = false) {
  try {
    if (path2 === "/health" && request.method === "GET") {
      return await healthCheck(env);
    }
    if (request.method !== "POST") {
      return json({
        error: "Method not allowed"
      }, 405);
    }
    const contentType = request.headers.get("Content-Type") || "";
    if (!contentType.includes("application/json")) {
      return json({
        error: "JSON request required"
      }, 415);
    }
    const maxSize = path2 === "/boards/markers/save" || path2 === "/boards/territory/batch" ? 262144 : 4096;
    const rawBody = await request.text();
    if (encoder.encode(rawBody).length > maxSize) {
      return json({
        error: "Request too large"
      }, 413);
    }
    let parsed;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      return json({
        error: "Invalid JSON"
      }, 400);
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return json({
        error: "Invalid request"
      }, 400);
    }
    if (guest && (typeof parsed.guest_id !== "string" ||
        !/^guest_[a-f0-9]{32}$/.test(parsed.guest_id))) {
      return json({ error: "Invalid guest ID" }, 400);
    }
    const validatedRequest = new Request(
      request.url,
      {
        method: "POST",
        headers: request.headers,
        body: rawBody
      }
    );
    switch (path2) {
      case "/boards/create":
        return await createBoard(validatedRequest, env);
      case "/boards/join":
        return await joinBoard(validatedRequest, env);
      case "/boards/load":
        return await loadBoard(validatedRequest, env);
      case "/boards/territory/batch":
        return await saveTerritoryBatch(validatedRequest, env);
      case "/boards/territory/save":
        return await saveTerritory(validatedRequest, env);
      case "/boards/markers/save":
        return await saveMarkers(validatedRequest, env);
      default:
        return json({
          error: "API endpoint not found"
        }, 404);
    }
  } catch (error) {
    console.error("Board API:", error.message);
    return json({
      error: "Server or database request failed"
    }, 500);
  }
}
async function verifyDiscordRequest(request, body) {
  const signature = request.headers.get(
    "X-Signature-Ed25519"
  );
  const timestamp = request.headers.get(
    "X-Signature-Timestamp"
  );
  if (!signature || !timestamp || !/^[0-9a-f]{128}$/i.test(signature)) {
    return false;
  }
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      hexToBytes(PUBLIC_KEY),
      { name: "Ed25519" },
      false,
      ["verify"]
    );
    return await crypto.subtle.verify(
      "Ed25519",
      key,
      hexToBytes(signature),
      encoder.encode(timestamp + body)
    );
  } catch {
    return false;
  }
}
function mapResponse(mode) {
  const buttons = [];
  if (!mode || mode === "goldrush") {
    buttons.push({
      type: 2,
      style: 5,
      label: "Open Goldrush",
      emoji: { name: "\u{1F3C6}" },
      url: MAP_URL + "?mode=goldrush"
    });
  }
  if (!mode || mode === "dunerush") {
    buttons.push({
      type: 2,
      style: 5,
      label: "Open Dunerush",
      emoji: { name: "\u{1F3DC}\uFE0F" },
      url: MAP_URL + "?mode=dunerush"
    });
  }
  return json({
    type: 4,
    data: {
      embeds: [{
        title: "Alliance Territory Planner",
        description: "Plan territory assignments, manage team colors, and explore the battlefield.\n\nSelect a map below to begin.",
        color: 13938487,
        footer: {
          text: "Goldrush Maps | Territory Planning"
        }
      }],
      components: [{
        type: 1,
        components: buttons
      }]
    }
  });
}
async function handleDiscord(request, env, ctx) {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed", {
      status: 405
    });
  }
  const body = await request.text();
  if (!await verifyDiscordRequest(request, body)) {
    return new Response("Invalid signature", {
      status: 401
    });
  }
  let interaction;
  try {
    interaction = JSON.parse(body);
  } catch {
    return new Response("Invalid JSON", {
      status: 400
    });
  }
  if (interaction.type === 1) {
    return json({ type: 1 });
  }
  if (interaction.type === 5 && interaction.data?.custom_id?.startsWith("gr_board:")) {
    return submitBoardModal(
      interaction,
      env,
      ctx,
      loadBoard
    );
  }
  if (interaction.type === 2) {
    switch (interaction.data.name) {
      case "board":
        return openBoardModal(interaction);
      case "ping":
        return json({
          type: 4,
          data: {
            content: "Goldrush Maps is online!"
          }
        });
      case "map":
        return json({ type: 12 });
      case "goldrush":
        return mapResponse("goldrush");
      case "dunerush":
        return mapResponse("dunerush");
      case "help":
        return json({
          type: 4,
          data: {
            content: "**Goldrush Maps Commands**\n`/map` - Launch Alliance Planner\n`/goldrush` - Open Goldrush\n`/dunerush` - Open Dunerush\n`/ping` - Check bot status\n`/help` - Show commands"
          }
        });
      default:
        return json({
          type: 4,
          data: {
            content: "Unknown command.",
            flags: 64
          }
        });
    }
  }
  return new Response("Unsupported interaction", {
    status: 400
  });
}
// Browser Access: only the official GitHub Pages origin receives CORS
// permission. This is a browser policy, not user authentication.
// Every board operation still verifies the existing alliance access code.
const GUEST_ORIGIN = new URL(MAP_URL).origin;
const GUEST_ENDPOINTS = new Set([
  "/boards/join",
  "/boards/load",
  "/boards/territory/batch",
  "/boards/territory/save",
  "/boards/markers/save"
]);

async function handleGuestAPI(request, env, path2) {
  const origin = request.headers.get("Origin");
  if (origin !== GUEST_ORIGIN) {
    return json({ error: "Guest access is available from the official GR Maps website" }, 403);
  }

  const headers = {
    "Access-Control-Allow-Origin": GUEST_ORIGIN,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "3600",
    "Vary": "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
    "Cache-Control": "no-store"
  };

  let response;
  if (!GUEST_ENDPOINTS.has(path2)) {
    response = json({
      error: "Guests can join and edit existing boards only"
    }, 403);
  } else if (request.method === "OPTIONS") {
    const method = request.headers.get("Access-Control-Request-Method");
    response = method === "POST"
      ? new Response(null, { status: 204 })
      : json({ error: "Method not allowed" }, 405);
  } else {
    response = await handleBoardAPI(request, env, path2, true);
  }

  const result = new Response(response.body, response);
  for (const [name, value] of Object.entries(headers)) {
    result.headers.set(name, value);
  }
  return result;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path2 = url.pathname;
    if (request.method === "GET" && path2 === "/") {
      return json({
        status: "online",
        application: "Goldrush Maps",
        application_id: APPLICATION_ID,
        map: MAP_URL,
        version: "2.5"
      });
    }
    if (path2 === "/interactions") {
      return handleDiscord(request, env, ctx);
    }
    if (path2.startsWith("/guest-api/")) {
      return handleGuestAPI(request, env, path2.slice("/guest-api".length));
    }
    const apiPath = path2.startsWith("/api/") ? path2.slice(4) : path2;
    if (apiPath === "/health" || apiPath.startsWith("/boards/")) {
      return handleBoardAPI(
        request,
        env,
        apiPath
      );
    }
    return new Response("Not Found", {
      status: 404
    });
  }
};
