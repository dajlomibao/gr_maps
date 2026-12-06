import {
    getActiveBoard,
    request
} from "./boards.mjs?v=5";

import {
    applySharedMarkers,
    resetSharedMarkers,
    refreshMarkers
} from "./markers.mjs?v=5";

const $ = id => document.getElementById(id);

const QUEUE_KEY = "gr-paint-queue:v1";
const BATCH_SIZE = 100;
const BATCH_DELAY = 300;
const POLL_DELAY = 3000;

let context = null;
let generation = 0;
let loading = false;
let markerSaving = false;
let ready = false;
let markerRevision = null;
let flushing = false;
let flushTimer = null;
let retryDelay = 1000;
let storageAvailable = true;
let connected = true;
let pending = {};

try {
    const saved = JSON.parse(
        localStorage.getItem(QUEUE_KEY)
    );

    if (
        saved &&
        typeof saved === "object" &&
        !Array.isArray(saved)
    ) {
        pending = saved;
    }
} catch {
    storageAvailable = false;
}

function queueKey(board, mapKey) {
    return board.board_id + ":" + mapKey;
}

function activeQueue() {
    const board = getActiveBoard();

    if (!board || !context) return null;

    return pending[
        queueKey(board, context.mapKey())
    ] || null;
}

function pendingCount() {
    return Object.values(pending).reduce(
        (total, group) =>
            total + Object.keys(group.edits || {}).length,
        0
    );
}

function persistQueue() {
    try {
        if (pendingCount()) {
            localStorage.setItem(
                QUEUE_KEY,
                JSON.stringify(pending)
            );
        } else {
            localStorage.removeItem(QUEUE_KEY);
        }

        storageAvailable = true;
    } catch {
        storageAvailable = false;
    }
}

function updateStatus() {
    if (!isShared()) return;

    const count = pendingCount();

    let text;

    if (count && !storageAvailable) {
        text = count + " pending - keep this tab open";
    } else if (count && !connected) {
        text = "Offline - " + count + " queued";
    } else if (count) {
        text = "Saving " + count + " territories...";
    } else if (!connected) {
        text = "Connection lost - retrying";
    } else if (!ready) {
        text = "Loading shared map...";
    } else {
        text = "Alliance map synchronized";
    }

    $("board-status").textContent = text;
    $("save-status").textContent = text;
    $("discord-status").textContent =
        "Shared alliance map";
}

export function isShared() {
    return Boolean(getActiveBoard());
}

// Tactical markers retain their existing
// revision-protected saving behavior.
export function canEditShared() {
    return ready &&
        connected &&
        !loading &&
        !markerSaving;
}

// Painting does not wait for network requests.
export function canPaintShared() {
    return ready;
}

function overlayPending(rows) {
    const result = new Map(
        rows.map(row => [
            String(row.tile_id),
            row.team_id
        ])
    );

    const group = activeQueue();

    if (group) {
        for (const [id, edit] of Object.entries(group.edits)) {
            result.set(id, edit.team_id);
        }
    }

    return Array.from(
        result,
        ([tile_id, team_id]) => ({
            tile_id,
            team_id
        })
    );
}

function scheduleFlush(delay = BATCH_DELAY) {
    if (flushTimer !== null) return;

    flushTimer = setTimeout(() => {
        flushTimer = null;
        flushPending();
    }, delay);
}

export function initSync(options) {
    context = options;

    window.addEventListener(
        "gr-board-changed",
        changeSharedMap
    );

    window.addEventListener("online", () => {
        retryDelay = 1000;

        if (flushTimer !== null) {
            clearTimeout(flushTimer);
            flushTimer = null;
        }

        scheduleFlush(0);
        refreshSharedMap();
    });

    window.addEventListener("offline", () => {
        connected = false;
        updateStatus();
    });

    document.addEventListener(
        "visibilitychange",
        () => {
            if (!document.hidden) {
                scheduleFlush(0);
                refreshSharedMap();
            }
        }
    );

    window.addEventListener("beforeunload", event => {
        if (pendingCount() && !storageAvailable) {
            event.preventDefault();
            event.returnValue = "";
        }
    });

    setInterval(() => {
        if (!document.hidden) {
            refreshSharedMap();

            if (pendingCount()) {
                scheduleFlush();
            }
        }
    }, POLL_DELAY);

    changeSharedMap();
}

export function changeSharedMap() {
    if (!context) return;

    generation++;
    ready = false;
    loading = false;
    markerRevision = null;

    context.resetHistory();
    resetSharedMarkers();

    if (!isShared()) {
        context.restoreLocal();
        refreshMarkers();

        $("marker-status").textContent =
            "Markers saved on this device.";

        if (pendingCount()) scheduleFlush();

        return;
    }

    context.showDefaults();

    const group = activeQueue();

    if (group) {
        context.applyTerritories(
            overlayPending([])
        );
    }

    updateStatus();
    refreshSharedMap();

    if (pendingCount()) scheduleFlush();
}

export async function refreshSharedMap() {
    const board = getActiveBoard();

    if (
        !context ||
        !board ||
        loading ||
        markerSaving ||
        flushing
    ) {
        return;
    }

    const version = generation;
    const key = context.mapKey();

    loading = true;

    try {
        const result = await request(
            "/boards/load",
            {
                access_code: board.access_code,
                map_key: key
            }
        );

        if (version !== generation) return;

        if (
            result.board_id !== board.board_id ||
            result.map_key !== key ||
            !Number.isSafeInteger(result.marker_revision)
        ) {
            throw new Error("Unexpected board response");
        }

        context.applyTerritories(
            overlayPending(result.territories)
        );

        if (markerRevision !== result.marker_revision) {
            applySharedMarkers(result.markers);
            markerRevision = result.marker_revision;
        }

        ready = true;
        connected = true;

        $("marker-status").textContent =
            "Shared markers synchronized";

    } catch (error) {
        if (version !== generation) return;

        // Keep the last loaded map editable.
        connected = false;

        $("marker-status").textContent =
            "Markers offline - reconnecting";

        console.error("Map sync:", error.message);

    } finally {
        if (version === generation) {
            loading = false;
            updateStatus();
        }

        if (pendingCount()) scheduleFlush();
    }
}

export function saveSharedTerritory(tile, teamId) {
    const board = getActiveBoard();

    if (!board || !canPaintShared()) {
        return false;
    }

    const mapKey = context.mapKey();
    const key = queueKey(board, mapKey);

    if (!pending[key]) {
        pending[key] = {
            board_id: board.board_id,
            access_code: board.access_code,
            map_key: mapKey,
            edits: {}
        };
    }

    const tileId = String(tile.id);

    pending[key].edits[tileId] = {
        team_id: teamId,
        edit_id: crypto.randomUUID()
    };

    persistQueue();

    // Optimistic update: paint immediately.
    context.applyTerritory(tile.id, teamId);

    updateStatus();
    scheduleFlush();

    return true;
}

async function flushPending() {
    if (flushing || loading) {
        scheduleFlush();
        return;
    }

    const entry = Object.entries(pending).find(
        ([, group]) =>
            Object.keys(group.edits || {}).length
    );

    if (!entry) return;

    const [key, group] = entry;

    const batch = Object.entries(group.edits)
        .slice(0, BATCH_SIZE);

    const edits = batch.map(([tile_id, edit]) => ({
        tile_id,
        team_id: edit.team_id
    }));

    flushing = true;

    let failed = false;

    try {
        const result = await request(
            "/boards/territory/batch",
            {
                access_code: group.access_code,
                map_key: group.map_key,
                edits
            }
        );

        if (
            result.board_id !== group.board_id ||
            result.map_key !== group.map_key ||
            result.saved !== edits.length
        ) {
            throw new Error("Unexpected save response");
        }

        const current = pending[key];

        if (current) {
            for (const [id, sent] of batch) {
                // Do not remove a newer edit made
                // while this request was in flight.
                if (
                    current.edits[id]?.edit_id ===
                    sent.edit_id
                ) {
                    delete current.edits[id];
                }
            }

            if (!Object.keys(current.edits).length) {
                delete pending[key];
            }
        }

        persistQueue();

        connected = true;
        retryDelay = 1000;

    } catch (error) {
        failed = true;
        connected = false;

        console.error(
            "Territory batch save:",
            error.message
        );

        retryDelay = Math.min(
            retryDelay * 2,
            30000
        );

    } finally {
        flushing = false;
        updateStatus();

        if (pendingCount()) {
            scheduleFlush(
                failed ? retryDelay : BATCH_DELAY
            );
        }

        if (!failed) {
            refreshSharedMap();
        }
    }
}

export async function saveSharedMarkers(records) {
    const board = getActiveBoard();

    if (
        !board ||
        !canEditShared() ||
        markerRevision === null
    ) {
        return false;
    }

    const version = generation;
    const key = context.mapKey();

    const rows = Object.entries(records).map(
        ([tileId, marker]) => ({
            tile_id: String(tileId),
            marker_type: marker.type,
            priority: marker.type === "target"
                ? marker.priority
                : null
        })
    );

    markerSaving = true;

    $("marker-status").textContent =
        "Saving tactical markers...";

    let failure = null;

    try {
        const result = await request(
            "/boards/markers/save",
            {
                access_code: board.access_code,
                map_key: key,
                revision: markerRevision,
                markers: rows
            }
        );

        if (version !== generation) return false;

        markerRevision = result.marker_revision;

        applySharedMarkers(result.markers);

        $("marker-status").textContent =
            "Tactical markers saved";

        return true;

    } catch (error) {
        if (version === generation) {
            failure = error.message;

            // Force a fresh marker revision before
            // allowing another marker edit.
            markerRevision = null;

            $("marker-status").textContent =
                failure;
        }

        return false;

    } finally {
        markerSaving = false;

        if (isShared()) {
            await refreshSharedMap();
        }

        if (failure && version === generation) {
            $("marker-status").textContent =
                failure + " Review the map and try again.";

            $("tile-status").textContent =
                failure + " Review the map and try again.";
        }
    }
}