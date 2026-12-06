import {
    getActiveBoard,
    request
} from "./boards.mjs?v=6";

import {
    applySharedMarkers,
    resetSharedMarkers,
    refreshMarkers
} from "./markers.mjs?v=8";

const $ = id => document.getElementById(id);

const QUEUE_KEY = "gr-paint-queue:v1";
const BATCH_SIZE = 100;
const BATCH_DELAY = 300;
const POLL_DELAY = 3000;

let context = null;
let generation = 0;
let loading = false;
let markerSaving = false;

const markerJobs = new Map();
let markerTimer = null;
let markerRetryDelay = 1000;
let syncFailure = null;
let batchFailure = null;

function markerJobKey(board, mapKey) {
    return board.board_id + ":" + mapKey;
}

function currentMarkerJob() {
    const board = getActiveBoard();

    if (!board || !context) return null;

    return markerJobs.get(
        markerJobKey(board, context.mapKey())
    ) || null;
}

function hasPendingMarkers() {
    return markerJobs.size > 0 || markerSaving;
}
let ready = false;
let markerRevision = null;
let flushing = false;
let flushTimer = null;
let retryDelay = 1000;
let storageAvailable = true;
let connected = true;
let pending = {};
let lastSavedAt = null;
let markerFailure = null;
let territoryFailure = null;
let nextRetryAt = 0;
let blockedQueues = new Set();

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
    const count = pendingCount();
    const shared = isShared();

    const indicator = $("database-indicator");

    if (!indicator) return;

    let state = "local";
    let title = "Local map";
    let detail = "Changes are stored on this device.";
    let icon = "L";
    let retry = false;

    const lastSave = lastSavedAt
        ? "Last confirmed save: " +
          lastSavedAt.toLocaleTimeString()
        : "No edits saved in this session yet.";

    if (territoryFailure && count) {
        state = "error";
        title = count + " territory changes not saved";
        detail = territoryFailure;
        icon = "!";
        retry = true;

    } else if (count && !storageAvailable) {
        state = "error";
        title = count + " unsaved changes";
        detail = "Device storage unavailable. Keep this Activity open.";
        icon = "!";
        retry = true;

    } else if (markerFailure) {
        state = "error";
        title = "Marker change not confirmed";
        detail = markerFailure +
            (count ? " | " + count + " territories pending." : "");
        icon = "!";
        retry = true;

    } else if (
        navigator.onLine === false &&
        (shared || count || hasPendingMarkers())
    ) {
        state = "offline";
        title = count
            ? "Offline - " + count + " pending"
            : "Connection interrupted";

        detail = count
            ? "Changes queued on this device. Retrying automatically."
            : "Waiting to reconnect. " + lastSave;

        icon = "!";
        retry = true;

    } else if (batchFailure && count) {
        state = "error";
        title = count + " territory changes awaiting confirmation";
        detail = batchFailure;
        icon = "!";
        retry = true;

    } else if (count && nextRetryAt > Date.now()) {
        state = "error";
        title = count + " changes awaiting retry";
        detail = "Database save not confirmed. Changes retained.";
        icon = "!";
        retry = true;

    } else if (count || hasPendingMarkers()) {
        state = "saving";

        title = count
            ? "Saving changes... (" + count + " pending)"
            : "Saving tactical markers...";

        detail = "Waiting for database confirmation.";
        icon = "";

    } else if (shared && syncFailure) {
        state = "error";
        title = "Synchronization interrupted";
        detail = syncFailure;
        icon = "!";
        retry = true;

    } else if (shared && !ready) {
        state = "loading";
        title = "Synchronizing board...";
        detail = "Loading shared alliance data.";
        icon = "";

    } else if (shared) {
        state = "saved";
        title = "All changes saved";
        detail = "Database confirmed. " + lastSave;
        icon = String.fromCharCode(10003);
    }

        const signature = JSON.stringify([
        state, title, detail, icon, retry
    ]);

    if (indicator.dataset.signature === signature) {
        return;
    }

    indicator.dataset.signature = signature;
    indicator.dataset.state = state;

    $("database-icon").textContent = icon;
    $("database-title").textContent = title;
    $("database-detail").textContent = detail;
    $("database-retry").hidden = !retry;

    if (shared) {
        $("board-status").textContent = title;
        $("save-status").textContent = title;
        $("discord-status").textContent =
            "Shared alliance map";
    }
}

function retryNow() {
    for (const [key, job] of markerJobs) {
        if (!job.conflict) continue;

        if (confirm(
            "Discard unconfirmed marker changes for " +
            job.map_key +
            " and reload the latest database version?"
        )) {
            markerJobs.delete(key);
            markerRevision = null;
            markerFailure = null;
        }
    }

    markerRetryDelay = 1000;
    batchFailure = null;

    if (markerTimer !== null) {
        clearTimeout(markerTimer);
        markerTimer = null;
    }

    scheduleMarkerFlush(0);
    retryDelay = 1000;
    nextRetryAt = 0;
    blockedQueues.clear();
    territoryFailure = null;

    if (flushTimer !== null) {
        clearTimeout(flushTimer);
        flushTimer = null;
    }

    scheduleFlush(0);
    refreshSharedMap();
    updateStatus();
}

export function isShared() {
    return Boolean(getActiveBoard());
}

// Tactical markers retain their existing
// revision-protected saving behavior.
export function canEditShared() {
    return ready &&
        markerRevision !== null &&
        !currentMarkerJob()?.conflict;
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
    if (!pendingCount()) return;

    const hasWork = Object.entries(pending).some(
        ([key, group]) =>
            !blockedQueues.has(key) &&
            Object.keys(group.edits || {}).length > 0
    );

    if (!hasWork) return;
    if (flushTimer !== null) return;

    delay = Math.max(
        delay,
        nextRetryAt - Date.now()
    );

    flushTimer = setTimeout(() => {
        flushTimer = null;
        flushPending();
    }, delay);
}

export function initSync(options) {
    context = options;

    $("database-retry").onclick = retryNow;

    window.addEventListener(
        "gr-before-board-leave",
        event => {
            if (
                (pendingCount() || markerSaving) &&
                !confirm(
                    "Some changes have not been confirmed by the database. " +
                    "Leave this board anyway?"
                )
            ) {
                event.preventDefault();
            }
        }
    );

    window.addEventListener(
        "gr-board-changed",
        changeSharedMap
    );

    window.addEventListener("online", () => {
        markerRetryDelay = 1000;
        scheduleMarkerFlush(0);
        retryDelay = 1000;
        nextRetryAt = 0;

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
                scheduleMarkerFlush(0);
                scheduleFlush(0);
                refreshSharedMap();
            }
        }
    );

    window.addEventListener("beforeunload", event => {
        if (pendingCount() || markerSaving) {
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
    markerFailure = null;
    lastSavedAt = null;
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

        updateStatus();

        return;
    }

    context.showDefaults();

    const markerJob = currentMarkerJob();

    if (markerJob) {
        applySharedMarkers(markerJob.rows);
        markerRevision = markerJob.revision;
    }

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
    const wasReady = ready;
    const wasConnected = connected;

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

        const markerJob = currentMarkerJob();

        if (!markerJob) {
            if (markerRevision !== result.marker_revision) {
                applySharedMarkers(result.markers);
                markerRevision = result.marker_revision;
            }
        } else {
            applySharedMarkers(markerJob.rows);
            markerRevision = markerJob.revision;
        }

        ready = true;
        connected = true;
        syncFailure = null;

        $("marker-status").textContent =
            currentMarkerJob()
                ? "Marker changes awaiting confirmation"
                : "Shared markers synchronized";

    } catch (error) {
        if (version !== generation) return;

        // A failed request does not necessarily mean
        // the internet connection is offline.
        connected = false;
        syncFailure = error.message;

        $("marker-status").textContent =
            "Marker synchronization interrupted";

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
        ([key, group]) =>
            !blockedQueues.has(key) &&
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
    updateStatus();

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
        nextRetryAt = 0;

        if (!blockedQueues.size) {
            territoryFailure = null;
        }

        lastSavedAt = new Date();
        batchFailure = null;

    } catch (error) {
        failed = true;
        batchFailure = error.message;

        const permanent =
            [400, 401, 403, 404, 413, 415, 422]
                .includes(error.status);

        if (permanent) {
            blockedQueues.add(key);
            territoryFailure =
                "Server rejected a batch. " +
                error.message +
                " Changes retained. Use Retry.";
        } else {
            connected = false;
        }

        console.error(
            "Territory batch save:",
            error.message
        );

        retryDelay = Math.min(
            retryDelay * 2,
            30000
        );

        nextRetryAt = Date.now() + retryDelay;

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

function scheduleMarkerFlush(delay = 300) {
    if (!markerJobs.size || markerTimer !== null) {
        return;
    }

    markerTimer = setTimeout(() => {
        markerTimer = null;
        flushMarkers();
    }, delay);
}

export function saveSharedMarkers(records) {
    const board = getActiveBoard();

    if (!board || !canEditShared()) {
        return false;
    }

    const mapKey = context.mapKey();
    const key = markerJobKey(board, mapKey);

    const rows = Object.entries(records).map(
        ([tileId, marker]) => ({
            tile_id: String(tileId),
            marker_type: marker.type,
            priority: marker.type === "target"
                ? marker.priority
                : null
        })
    );

    let job = markerJobs.get(key);

    if (!job) {
        job = {
            board_id: board.board_id,
            access_code: board.access_code,
            map_key: mapKey,
            revision: markerRevision,
            rows: [],
            sequence: 0,
            conflict: false
        };

        markerJobs.set(key, job);
    }

    job.rows = rows;
    job.sequence++;

    markerFailure = null;

    // Update the visible markers immediately.
    applySharedMarkers(rows);

    $("marker-status").textContent =
        "Saving tactical markers...";

    updateStatus();
    scheduleMarkerFlush();

    return true;
}

async function flushMarkers() {
    if (markerSaving) {
        scheduleMarkerFlush();
        return;
    }

    const entry = Array.from(markerJobs.entries())
        .find(([, job]) => !job.conflict);

    if (!entry) return;

    const [key, job] = entry;

    const sequence = job.sequence;
    const rows = job.rows;
    const revision = job.revision;

    markerSaving = true;

    updateStatus();

    let retry = false;
    let refresh = false;

    try {
        const result = await request(
            "/boards/markers/save",
            {
                access_code: job.access_code,
                map_key: job.map_key,
                revision,
                markers: rows
            }
        );

        if (
            result.board_id !== job.board_id ||
            result.map_key !== job.map_key ||
            !Number.isSafeInteger(result.marker_revision)
        ) {
            throw new Error("Unexpected marker save response");
        }

        job.revision = result.marker_revision;

        const board = getActiveBoard();

        const active = board &&
            markerJobKey(board, context.mapKey()) === key;

        if (active) {
            markerRevision = result.marker_revision;
        }

        // Do not remove edits made during the request.
        if (job.sequence === sequence) {
            markerJobs.delete(key);

            if (active) {
                applySharedMarkers(result.markers);

                $("marker-status").textContent =
                    "Tactical markers saved";
            }
        }

        markerRetryDelay = 1000;
        lastSavedAt = new Date();
        markerFailure = null;
        connected = true;

        refresh = true;

    } catch (error) {
        if (error.status === 409) {
            // Never overwrite another member's
            // newer marker revision automatically.
            job.conflict = true;

            markerFailure =
                "Another member changed the markers. " +
                "Your pending marker edits were not confirmed.";

            const discard = window.confirm(
                "Another member changed the markers. " +
                "Discard your unconfirmed marker edits " +
                "and reload the latest shared markers?"
            );

            if (discard) {
                markerJobs.delete(key);

                if (!currentMarkerJob()) {
                    markerRevision = null;
                }

                markerFailure = null;
                refresh = true;
            }

        } else if (
            [400, 401, 403, 404, 413, 415, 422]
                .includes(error.status)
        ) {
            job.conflict = true;

            markerFailure =
                "Marker save rejected: " + error.message;

        } else {
            markerFailure =
                "Marker save not confirmed. Retrying: " +
                error.message;

            retry = true;

            markerRetryDelay = Math.min(
                markerRetryDelay * 2,
                30000
            );
        }

    } finally {
        markerSaving = false;

        updateStatus();

        if (
            Array.from(markerJobs.values())
                .some(job => !job.conflict)
        ) {
            scheduleMarkerFlush(
                retry ? markerRetryDelay : 300
            );
        }

        if (refresh && isShared()) {
            refreshSharedMap();
        }
    }
}

window.grSaveStatus = function () {
    const result = {
        pending: pendingCount(),
        savingTerritories: flushing,
        savingMarkers: markerSaving,
        connected,
        ready,
        lastSavedAt,
        territoryFailure,
        markerFailure,
        queues: Object.values(pending).map(group => ({
            map: group.map_key,
            pending: Object.keys(group.edits || {}).length
        }))
    };

    console.log(result);

    return result;
};