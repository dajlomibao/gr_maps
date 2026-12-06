import mapLayout from "../map-layout.json";
const APPLICATION_ID = "1578962170446745790";

const PUBLIC_KEY =
    "23e4d167ddd85b64d897519d826b58cd88324fa3968766a65c436d0a6c42b9c4";

const MAP_URL = "https://dajlomibao.github.io/gr_maps/";

const encoder = new TextEncoder();

const MAP_KEYS = [
    "goldrush",
    "dunerush",
    "islandGoldrush",
    "clamTournament"
];


// ==========================================
// GENERAL UTILITIES
// ==========================================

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
        hex.match(/.{2}/g).map(byte => parseInt(byte, 16))
    );
}

function generateCode(prefix, length = 16) {
    const bytes = crypto.getRandomValues(
        new Uint8Array(length)
    );

    const hex = Array.from(bytes)
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");

    return prefix + "-" + hex.toUpperCase();
}

async function hashCode(code) {
    const normalized = code.trim().toUpperCase();

    const digest = await crypto.subtle.digest(
        "SHA-256",
        encoder.encode(normalized)
    );

    return Array.from(new Uint8Array(digest))
        .map(byte => byte.toString(16).padStart(2, "0"))
        .join("");
}


// ==========================================
// SUPABASE CONNECTION
// ==========================================

async function supabase(
    env,
    path,
    method = "GET",
    body = undefined,
    prefer = "return=representation"
) {
    const baseUrl = env.SUPABASE_URL?.replace(/\/+$/, "");
    const key = env.SUPABASE_SERVICE_KEY?.trim();

    if (!baseUrl) {
        throw new Error("SUPABASE_URL is missing");
    }

    if (!key) {
        throw new Error("SUPABASE_SERVICE_KEY is missing");
    }

    const headers = {
        "apikey": key,
        "Content-Type": "application/json",
        "Prefer": prefer
    };

    // Support legacy service_role JWT keys.
    if (key.startsWith("eyJ")) {
        headers.Authorization = "Bearer " + key;
    }

    const response = await fetch(
        baseUrl + "/rest/v1/" + path,
        {
            method,
            headers,
            body: body === undefined
                ? undefined
                : JSON.stringify(body)
        }
    );

    if (!response.ok) {
        console.error(
            "Supabase request failed:",
            response.status
        );

        throw new Error(
            "Database request failed: HTTP " + response.status
        );
    }

    if (response.status === 204) {
        return null;
    }

    return response.json();
}


// ==========================================
// BOARD AUTHORIZATION
// ==========================================

async function findBoard(env, accessCode) {
    if (
        typeof accessCode !== "string" ||
        !/^GR-[A-F0-9]{32}$/i.test(accessCode.trim())
    ) {
        return null;
    }

    const hash = await hashCode(accessCode);

    const boards = await supabase(
        env,
        "alliance_boards" +
        "?access_code_hash=eq." + hash +
        "&select=board_id,board_name,created_at" +
        "&limit=1"
    );

    return boards[0] || null;
}


// ==========================================
// CREATE ALLIANCE BOARD
// ==========================================

async function createBoard(request, env) {
    // Fail closed if rate limiting is not configured.
    if (!env.BOARD_CREATE_LIMITER) {
        return json({
            error: "Board creation is not configured"
        }, 503);
    }

    const ip = request.headers.get(
        "CF-Connecting-IP"
    ) || "unknown";

    const { success } =
        await env.BOARD_CREATE_LIMITER.limit({
            key: ip
        });

    if (!success) {
        return json({
            error: "Too many board creation requests"
        }, 429);
    }

    const body = await request.json();

    const name = typeof body.board_name === "string"
        ? body.board_name.trim()
        : "";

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

    const board = rows[0];

    return json({
        success: true,
        board_id: board.board_id,
        board_name: board.board_name,
        access_code: accessCode,
        owner_key: ownerKey,
        created_at: board.created_at
    }, 201);
}


// ==========================================
// JOIN ALLIANCE BOARD
// ==========================================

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
        board_id: board.board_id,
        board_name: board.board_name,
        created_at: board.created_at
    });
}


// ==========================================
// LOAD SHARED MAP DATA
// ==========================================

async function loadRows(env, table, filters, columns) {
    const rows = [];
    const pageSize = 500;
    let offset = 0;

    while (true) {
        const page = await supabase(
            env,
            table +
            "?" + filters +
            "&select=" + columns +
            "&order=tile_id.asc" +
            "&limit=" + pageSize +
            "&offset=" + offset
        );

        rows.push(...page);

        if (page.length < pageSize) {
            break;
        }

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

    const filters =
        "board_id=eq." + board.board_id +
        "&map_key=eq." + map_key;

    const [territories, markers] = await Promise.all([
        loadRows(
            env,
            "board_territories",
            filters,
            "tile_id,team_id"
        ),

        loadRows(
            env,
            "board_markers",
            filters,
            "tile_id,marker_type,priority"
        )
    ]);

    return json({
        success: true,
        board_id: board.board_id,
        board_name: board.board_name,
        map_key,
        territories,
        markers
    });
}


// ==========================================
// DATABASE HEALTH CHECK
// ==========================================
// ==========================================
// SAVE SHARED TERRITORY
// ==========================================

async function saveTerritory(request, env) {

    const {
        access_code,
        map_key,
        tile_id,
        team_id
    } = await request.json();

    // Validate map type.

    if (!MAP_KEYS.includes(map_key)) {
        return json({
            error: "Invalid map type"
        }, 400);
    }

    const map = mapLayout.maps[map_key];

    // Validate territory ID.

    if (
        typeof tile_id !== "string" &&
        typeof tile_id !== "number"
    ) {
        return json({
            error: "Invalid territory ID"
        }, 400);
    }

    const tile = map.tiles.find(
        item => String(item.id) === String(tile_id)
    );

    if (!tile) {
        return json({
            error: "Territory does not exist on this map"
        }, 400);
    }

    // Validate team color.

    if (
        !Number.isInteger(team_id) ||
        !map.teams.some(team => team.id === team_id)
    ) {
        return json({
            error: "Invalid team for this map"
        }, 400);
    }

    // Authorize alliance access.

    const board = await findBoard(
        env,
        access_code
    );

    if (!board) {
        return json({
            error: "Invalid alliance access code"
        }, 401);
    }

    // Insert or update only the selected territory.

    const rows = await supabase(
        env,
        "board_territories" +
        "?on_conflict=board_id,map_key,tile_id",
        "POST",
        {
            board_id: board.board_id,
            map_key: map_key,
            tile_id: String(tile.id),
            team_id: team_id,
            updated_at: new Date().toISOString()
        },
        "resolution=merge-duplicates,return=representation"
    );

    return json({
        success: true,
        board_id: board.board_id,
        map_key: map_key,
        tile_id: String(tile.id),
        team_id: team_id,
        updated_at: rows[0].updated_at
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


// ==========================================
// BOARD API ROUTER
// ==========================================

async function handleBoardAPI(request, env, path) {
    try {
        if (
            path === "/health" &&
            request.method === "GET"
        ) {
            return await healthCheck(env);
        }

        if (request.method !== "POST") {
            return json({
                error: "Method not allowed"
            }, 405);
        }

        const contentType =
            request.headers.get("Content-Type") || "";

        if (!contentType.includes("application/json")) {
            return json({
                error: "JSON request required"
            }, 415);
        }

        const rawBody = await request.text();

        if (encoder.encode(rawBody).length > 4096) {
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

        if (
            !parsed ||
            typeof parsed !== "object" ||
            Array.isArray(parsed)
        ) {
            return json({
                error: "Invalid request"
            }, 400);
        }

        const validatedRequest = new Request(request.url, {
            method: "POST",
            headers: request.headers,
            body: rawBody
        });

        switch (path) {
            case "/boards/create":
                return await createBoard(
                    validatedRequest, env
                );

            case "/boards/join":
                return await joinBoard(
                    validatedRequest, env
                );

            case "/boards/load":
                return await loadBoard(
                    validatedRequest, env
                );

            case "/boards/territory/save":
                return await saveTerritory(
                    validatedRequest, env
                );

            default:
                return json({
                    error: "API endpoint not found"
                }, 404);
        }

    } catch (error) {
        console.error("Board API error:", error.message);

        return json({
            error: "Server or database request failed",
            description: error.message
        }, 500);
    }
}


// ==========================================
// DISCORD SIGNATURE VERIFICATION
// ==========================================

async function verifyDiscordRequest(request, body) {
    const signature = request.headers.get(
        "X-Signature-Ed25519"
    );

    const timestamp = request.headers.get(
        "X-Signature-Timestamp"
    );

    if (!signature || !timestamp) return false;

    if (!/^[0-9a-f]{128}$/i.test(signature)) {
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


// ==========================================
// EXISTING MAP LINK RESPONSE
// ==========================================

function mapResponse(mode) {
    const buttons = [];

    if (!mode || mode === "goldrush") {
        buttons.push({
            type: 2,
            style: 5,
            label: "Open Goldrush",
            emoji: { name: "🏆" },
            url: MAP_URL + "?mode=goldrush"
        });
    }

    if (!mode || mode === "dunerush") {
        buttons.push({
            type: 2,
            style: 5,
            label: "Open Dunerush",
            emoji: { name: "🏜️" },
            url: MAP_URL + "?mode=dunerush"
        });
    }

    return json({
        type: 4,
        data: {
            embeds: [{
                title: "Alliance Territory Planner",
                description:
                    "Plan territory assignments, manage team colors, " +
                    "and explore the battlefield.\n\n" +
                    "Select a map below to begin.",
                color: 0xD4AF37,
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


// ==========================================
// DISCORD INTERACTIONS
// ==========================================

async function handleDiscord(request) {
    if (request.method !== "POST") {
        return new Response("Method Not Allowed", {
            status: 405
        });
    }

    const body = await request.text();

    if (!(await verifyDiscordRequest(request, body))) {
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

    if (interaction.type === 2) {
        switch (interaction.data.name) {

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
                        content:
                            "**Goldrush Maps Commands**\n" +
                            "`/map` - Launch Alliance Planner\n" +
                            "`/goldrush` - Open Goldrush\n" +
                            "`/dunerush` - Open Dunerush\n" +
                            "`/ping` - Check bot status\n" +
                            "`/help` - Show commands"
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


// ==========================================
// MAIN CLOUDFLARE WORKER
// ==========================================

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        const path = url.pathname;

        if (
            request.method === "GET" &&
            path === "/"
        ) {
            return json({
                status: "online",
                application: "Goldrush Maps",
                application_id: APPLICATION_ID,
                map: MAP_URL,
                version: "2.0"
            });
        }

        if (path === "/interactions") {
            return handleDiscord(request);
        }

        // Supports Discord proxy mappings that
        // preserve or remove the /api prefix.

        const apiPath = path.startsWith("/api/")
            ? path.slice(4)
            : path;

        if (
            apiPath === "/health" ||
            apiPath.startsWith("/boards/")
        ) {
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
