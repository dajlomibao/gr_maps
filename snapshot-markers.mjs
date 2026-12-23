import {
    isShared,
    canEditShared,
    saveSharedMarkers
} from "./snapshot-sync.mjs?v=2";

const NS = "http://www.w3.org/2000/svg";
const $ = id => document.getElementById(id);

const KEYS = [
    "goldrush",
    "dunerush",
    "islandGoldrush",
    "clamTournament"
];

const markers = Object.fromEntries(
    KEYS.map(key => [key, {}])
);

const history = Object.fromEntries(
    KEYS.map(key => [key, []])
);

let sharedMarkers = {};
const drawnMarkers = new WeakMap();
let tool = "paint";
let visible = true;
let context = null;

for (const key of KEYS) {
    try {
        const saved = JSON.parse(
            localStorage.getItem("gr-markers:v1:" + key)
        );

        if (
            saved &&
            typeof saved === "object" &&
            !Array.isArray(saved)
        ) {
            markers[key] = saved;
        }
    } catch {}
}

function svgElement(tag, attrs = {}) {
    const element = document.createElementNS(NS, tag);

    for (const [key, value] of Object.entries(attrs)) {
        element.setAttribute(key, String(value));
    }

    return element;
}

function currentKey() {
    return context.mapKey();
}

function currentMarkers() {
    return isShared()
        ? sharedMarkers
        : markers[currentKey()];
}

function targets(records = currentMarkers()) {
    return Object.entries(records)
        .filter(([, marker]) => marker.type === "target" && marker.priority > 0)
        .sort((a, b) => a[1].priority - b[1].priority);
}

function normalizePriorities(records) {
    targets(records).forEach(([, marker], index) => {
        marker.priority = index + 1;
    });
}

function remember() {
    const key = currentKey();

    history[key].push(
        JSON.stringify(markers[key])
    );

    if (history[key].length > 100) {
        history[key].shift();
    }
}

function saveLocal() {
    try {
        localStorage.setItem(
            "gr-markers:v1:" + currentKey(),
            JSON.stringify(markers[currentKey()])
        );

        $("marker-status").textContent =
            "Markers saved on this device.";

    } catch {
        $("marker-status").textContent =
            "Markers saved in this tab only.";
    }
}

async function editMarkers(action) {
    if (!context) return;

    if (isShared() && !canEditShared()) {
        $("tile-status").textContent =
            "Please wait for synchronization.";

        return;
    }

    const next = JSON.parse(
        JSON.stringify(currentMarkers())
    );

    action(next);

    normalizePriorities(next);

    if (
        JSON.stringify(next) ===
        JSON.stringify(currentMarkers())
    ) {
        return;
    }

    if (isShared()) {
        await saveSharedMarkers(next);
        return;
    }

    remember();

    markers[currentKey()] = next;

    saveLocal();
    refreshMarkers();
}

export function applySharedMarkers(rows) {
    const next = {};

    for (const row of rows) {
        next[row.tile_id] = {
            type: row.marker_type,
            priority: row.priority
        };
    }

    sharedMarkers = next;

    refreshMarkers();
}

export function resetSharedMarkers() {
    sharedMarkers = {};

    refreshMarkers();
}

export function setMarkerTool(value) {
    tool = value;

    document.querySelectorAll("[data-marker-tool]")
        .forEach(button => {
            button.setAttribute(
                "aria-pressed",
                String(button.dataset.markerTool === tool)
            );
        });
}

export function handleMarkerClick(tile) {
    if (!context || tool === "paint") {
        return false;
    }

    const selectedTool = tool;

    editMarkers(records => {
        const previous = records[tile.id];

        if (
            selectedTool === "target" &&
            (previous?.type !== "target" || previous.priority === 0)
        ) {
            records[tile.id] = {
                type: "target",
                priority: targets(records).length + 1
            };
        }

        if (selectedTool === "attack") {
            records[tile.id] = {
                type: "target",
                priority: 0
            };
        }

        if (selectedTool === "red_x") {
            records[tile.id] = {
                type: "red_x",
                priority: null
            };
        }

        if (selectedTool === "erase") {
            delete records[tile.id];
        }
    });

    return true;
}

function drawMarker(tile, record) {
    const node = context.nodes.get(tile.id);

    if (!node) return;

    const signature = visible && record
        ? JSON.stringify(record)
        : "";

    if (drawnMarkers.get(node.group) === signature) {
        return;
    }

    drawnMarkers.set(node.group, signature);

    node.group.querySelector(".tactical-marker")?.remove();

    if (!record || !visible) return;

    const radius = Math.min(tile.w, tile.h) * 32;

    const group = svgElement("g", {
        class: "tactical-marker",
        transform:
            `translate(${tile.w * 60} ${tile.h * 60})`,
        "pointer-events": "none"
    });

    if (record.type === "target" && record.priority > 0) {
        group.append(
            svgElement("circle", {
                r: radius,
                fill: "#171717",
                stroke: "#171717",
                "stroke-width": radius * 0.28
            }),

            svgElement("circle", {
                r: radius,
                fill: "#171717",
                stroke: "#ffda44",
                "stroke-width": radius * 0.12
            }),

            svgElement("circle", {
                r: radius * 0.76,
                fill: "none",
                stroke: "#ffda44",
                "stroke-width": radius * 0.035
            })
        );

        const label = svgElement("text", {
            class: "marker-target-label",
            x: 0,
            y: 0,
            "font-size": radius *
                (record.priority >= 100 ? 0.65 : 1)
        });

        label.textContent = record.priority;

        group.append(label);
    }

    if (record.type === "target" && record.priority === 0) {
        // Two silver swords on a dark, orange-rimmed badge, with no number.
        const badge = svgElement("g", {
            transform: `scale(${radius / 32})`
        });

        badge.append(svgElement("circle", {
            r: 30, fill: "#2b180f", stroke: "#ff9f43", "stroke-width": 4
        }));

        for (const angle of [-45, 45]) {
            const sword = svgElement("g", {
                transform: `rotate(${angle})`
            });

            sword.append(
                svgElement("path", {
                    d: "M0 -25 L5 -16 L3 6 L-3 6 L-5 -16 Z",
                    fill: "#f5f5f5", stroke: "#111111",
                    "stroke-width": 1.6, "stroke-linejoin": "round"
                }),
                svgElement("path", {
                    d: "M-8 7 H8 M0 8 V19",
                    fill: "none", stroke: "#151515",
                    "stroke-width": 6, "stroke-linecap": "round"
                }),
                svgElement("path", {
                    d: "M-8 7 H8 M0 8 V19",
                    fill: "none", stroke: "#ffb45f",
                    "stroke-width": 3.6, "stroke-linecap": "round"
                })
            );
            badge.append(sword);
        }

        group.append(badge);
    }

    if (record.type === "red_x") {
        const r = radius * 0.75;

        const path = `M${-r} ${-r} L${r} ${r}
                      M${r} ${-r} L${-r} ${r}`;

        group.append(
            svgElement("path", {
                d: path,
                fill: "none",
                stroke: "#391010",
                "stroke-width": radius * 0.48,
                "stroke-linecap": "round"
            }),

            svgElement("path", {
                d: path,
                fill: "none",
                stroke: "#ff3535",
                "stroke-width": radius * 0.28,
                "stroke-linecap": "round"
            })
        );
    }

    node.group.append(group);
}

function moveTarget(id, direction) {
    editMarkers(records => {
        const ordered = targets(records);

        const index = ordered.findIndex(
            ([key]) => key === id
        );

        const next = index + direction;

        if (
            index < 0 ||
            next < 0 ||
            next >= ordered.length
        ) {
            return;
        }

        [ordered[index], ordered[next]] =
            [ordered[next], ordered[index]];

        ordered.forEach(([, marker], position) => {
            marker.priority = position + 1;
        });
    });
}

function button(label, action, disabled = false) {
    const element = document.createElement("button");

    element.type = "button";
    element.textContent = label;
    element.disabled = disabled;
    element.onclick = action;

    return element;
}

function renderPriorityList() {
    const list = $("target-list");
    const ordered = targets();

    list.replaceChildren();

    $("target-count").textContent = ordered.length;

    if (!ordered.length) {
        const empty = document.createElement("div");

        empty.className = "target-empty";
        empty.textContent = "No targets marked yet.";

        list.append(empty);

        return;
    }

    ordered.forEach(([id, marker], index) => {
        const tile = context.map().tiles.find(
            tile => String(tile.id) === String(id)
        );

        const row = document.createElement("div");

        row.className = "target-row";

        const number = document.createElement("span");

        number.className = "target-number";
        number.textContent = marker.priority;

        const name = button(
            tile ? `${tile.type} ${id}` : id,
            () => {
                if (!tile) return;

                const node = context.nodes.get(tile.id);

                node?.group.focus();

                node?.group.scrollIntoView({
                    behavior: "smooth",
                    block: "center",
                    inline: "center"
                });
            }
        );

        name.className = "target-name";

        const up = button(
            "↑",
            () => moveTarget(id, -1),
            index === 0
        );

        up.title = "Increase priority";

        const down = button(
            "↓",
            () => moveTarget(id, 1),
            index === ordered.length - 1
        );

        down.title = "Decrease priority";

        const remove = button("×", () => {
            editMarkers(records => {
                delete records[id];
            });
        });

        remove.title = "Remove target";

        row.append(number, name, up, down, remove);

        list.append(row);
    });
}

export function refreshMarkers() {
    if (!context) return;

    for (const tile of context.map().tiles) {
        drawMarker(
            tile,
            currentMarkers()[tile.id]
        );
    }

    renderPriorityList();

    $("undo-marker").disabled =
        isShared() ||
        !history[currentKey()].length;

    $("clear-markers").disabled =
        !Object.keys(currentMarkers()).length;
}

export function initMarkers(options) {
    context = options;

    document.querySelectorAll("[data-marker-tool]")
        .forEach(button => {
            button.onclick = () => {
                setMarkerTool(button.dataset.markerTool);
            };
        });

    $("show-markers").onchange = event => {
        visible = event.target.checked;
        refreshMarkers();
    };

    $("undo-marker").onclick = () => {
        if (isShared()) return;

        const key = currentKey();
        const previous = history[key].pop();

        if (!previous) return;

        markers[key] = JSON.parse(previous);

        saveLocal();
        refreshMarkers();
    };

    $("clear-markers").onclick = () => {
        if (!Object.keys(currentMarkers()).length) {
            return;
        }

        const warning = isShared()
            ? "Clear all tactical markers for everyone on this alliance map?"
            : "Clear all tactical markers on this map?";

        if (!confirm(warning)) return;

        editMarkers(records => {
            for (const id of Object.keys(records)) {
                delete records[id];
            }
        });
    };

    setMarkerTool("paint");
    refreshMarkers();
}