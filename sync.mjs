import {
    getActiveBoard,
    request
} from "./boards.mjs?v=4";

import {
    applySharedMarkers,
    resetSharedMarkers,
    refreshMarkers
} from "./markers.mjs";

let context = null;
let generation = 0;
let loading = false;
let saving = false;
let ready = false;
let markerRevision = null;

function status(text) {
    document.getElementById("board-status").textContent = text;
    document.getElementById("save-status").textContent = text;
    document.getElementById("marker-status").textContent = text;
}

export function isShared() {
    return Boolean(getActiveBoard());
}

export function canEditShared() {
    return ready && !saving && !loading;
}

export function initSync(options) {
    context = options;

    window.addEventListener(
        "gr-board-changed",
        changeSharedMap
    );

    setInterval(() => {
        if (
            isShared() &&
            !saving &&
            !loading &&
            !document.hidden
        ) {
            refreshSharedMap();
        }
    }, 3000);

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

        document.getElementById("marker-status").textContent =
            "Markers saved on this device.";

        return;
    }

    context.showDefaults();

    status("Loading shared map...");

    refreshSharedMap();
}

export async function refreshSharedMap() {
    const board = getActiveBoard();

    if (!context || !board || loading || saving) {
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

        context.applyTerritories(result.territories);

        if (markerRevision !== result.marker_revision) {
            applySharedMarkers(result.markers);
            markerRevision = result.marker_revision;
        }

        ready = true;

        status("Alliance map synchronized");

    } catch (error) {
        if (version !== generation) return;

        ready = false;

        status("Connection lost · retrying");

        console.error("Map sync:", error.message);

    } finally {
        if (version === generation) {
            loading = false;
        }
    }
}

export async function saveSharedTerritory(tile, teamId) {
    const board = getActiveBoard();

    if (!board || !canEditShared()) {
        return false;
    }

    const version = generation;
    const key = context.mapKey();

    saving = true;

    status("Saving territory...");

    try {
        const result = await request(
            "/boards/territory/save",
            {
                access_code: board.access_code,
                map_key: key,
                tile_id: String(tile.id),
                team_id: teamId
            }
        );

        if (version !== generation) return false;

        context.applyTerritory(
            tile.id,
            result.team_id
        );

        status("Territory saved");

        return true;

    } catch (error) {
        if (version === generation) {
            ready = false;
            status("Save not confirmed · retrying");
            console.error(error.message);
        }

        return false;

    } finally {
        saving = false;

        if (isShared()) {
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

    saving = true;

    status("Saving tactical markers...");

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

        status("Tactical markers saved");

        return true;

    } catch (error) {
        if (version === generation) {
            ready = false;
            failure = error.message;
            status(failure);
        }

        return false;

    } finally {
        saving = false;

        if (isShared()) {
            await refreshSharedMap();
        }

        if (failure && version === generation) {
            document.getElementById("marker-status").textContent =
                failure + " Review the map and try again.";

            document.getElementById("tile-status").textContent =
                failure + " Review the map and try again.";
        }
    }
}