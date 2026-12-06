// ==========================================
// GOLDRUSH MAPS - ALLIANCE BOARDS
// ==========================================

const $ = id => document.getElementById(id);

const STORAGE_KEY = "gr-board-session:v1";

const isDiscord = new URLSearchParams(
    window.location.search
).has("frame_id");

const API = "/api";

let activeBoard = null;
let busy = false;


// ==========================================
// API COMMUNICATION
// ==========================================

export async function request(endpoint, payload) {

    if (!isDiscord) {
        throw new Error(
            "Alliance boards are currently available " +
            "inside the Discord Activity only."
        );
    }

    const response = await fetch(
        API + endpoint,
        {
            method: "POST",

            headers: {
                "Content-Type": "application/json"
            },

            cache: "no-store",

            signal: AbortSignal.timeout(15000),

            body: JSON.stringify(payload)
        }
    );

    let result;

    try {
        result = await response.json();
    } catch {
        throw new Error(
            "Invalid API response (HTTP " +
            response.status + ")"
        );
    }

    if (!response.ok || result.success !== true) {
        const error = new Error(
            result.error ||
            "Request failed (HTTP " +
            response.status + ")"
        );

        error.status = response.status;
        throw error;
    }

    return result;
}


// ==========================================
// SESSION STORAGE
// ==========================================

function rememberBoard() {

    try {
        if (
            activeBoard &&
            $("board-remember").checked
        ) {
            localStorage.setItem(
                STORAGE_KEY,
                JSON.stringify({
                    access_code: activeBoard.access_code
                })
            );
        } else {
            localStorage.removeItem(STORAGE_KEY);
        }
    } catch {
        message(
            "This device could not save the board session.",
            true
        );
    }
}

function readSavedBoard() {

    try {
        const saved = JSON.parse(
            localStorage.getItem(STORAGE_KEY)
        );

        if (
            typeof saved?.access_code === "string" &&
            /^GR-[A-F0-9]{32}$/i.test(saved.access_code)
        ) {
            return saved;
        }

        return null;

    } catch {
        return null;
    }
}


// ==========================================
// INTERFACE HELPERS
// ==========================================

function message(text = "", error = false) {
    const element = $("board-message");

    element.textContent = text;
    element.dataset.error = String(error);
}

function updateLayout() {

    const expanded =
        !$("board-menu").hidden ||
        !$("board-credentials").hidden;

    $("main").classList.toggle(
        "board-expanded",
        expanded
    );
}

function showMenu(show) {

    $("board-menu").hidden = !show;

    $("board-toggle").setAttribute(
        "aria-expanded",
        String(show)
    );

    updateLayout();
}

function selectTab(tab) {

    const joining = tab === "join";

    $("board-join-form").hidden = !joining;
    $("board-create-form").hidden = joining;

    $("board-join-tab").setAttribute(
        "aria-pressed",
        String(joining)
    );

    $("board-create-tab").setAttribute(
        "aria-pressed",
        String(!joining)
    );

    message();
}

function setBusy(value) {

    busy = value;

    document.querySelectorAll(
        "#board-panel button, " +
        "#board-menu input"
    ).forEach(element => {
        element.disabled = value;
    });
}

function updateInterface() {

    const connected = Boolean(activeBoard);

    $("board-panel").classList.toggle(
        "connected",
        connected
    );

    $("board-copy").hidden = !connected;
    $("board-leave").hidden = !connected;

    if (connected) {

        $("board-title").textContent =
            activeBoard.board_name;

        $("board-status").textContent =
            "Loading shared map...";

        $("board-toggle").textContent =
            "Switch Board";

        $("discord-status").textContent =
            "Shared alliance map";

    } else {

        $("board-title").textContent =
            "Local Map";

        $("board-status").textContent =
            "Not connected to an alliance";

        $("board-toggle").textContent =
            "Alliance Boards";

        $("discord-status").textContent =
            "Local map mode";
    }
}


// ==========================================
// ACTIVATE BOARD
// ==========================================

function activateBoard(result, accessCode) {

    activeBoard = {
        board_id: result.board_id,
        board_name: result.board_name,
        access_code: accessCode
    };

    rememberBoard();
    updateInterface();

    // Reserved for territory and marker
    // synchronization in the next stage.

    window.dispatchEvent(
        new CustomEvent("gr-board-changed", {
            detail: {
                board_id: activeBoard.board_id,
                board_name: activeBoard.board_name
            }
        })
    );
}

export function getActiveBoard() {

    return activeBoard
        ? { ...activeBoard }
        : null;
}


// ==========================================
// JOIN BOARD
// ==========================================

async function joinBoard(code) {

    const accessCode = code.trim().toUpperCase();

    if (!/^GR-[A-F0-9]{32}$/.test(accessCode)) {
        throw new Error(
            "Please enter a valid alliance access code."
        );
    }

    const result = await request(
        "/boards/join",
        {
            access_code: accessCode
        }
    );

    activateBoard(result, accessCode);

    $("board-code").value = "";

    message();
    showMenu(false);

    return result;
}


// ==========================================
// CREATE BOARD
// ==========================================

async function createBoard(name) {

    const boardName = name.trim();

    if (!boardName || boardName.length > 60) {
        throw new Error(
            "Enter an alliance name of 1–60 characters."
        );
    }

    const result = await request(
        "/boards/create",
        {
            board_name: boardName
        }
    );

    $("created-access-code").value =
        result.access_code;

    $("created-owner-key").value =
        result.owner_key;

    $("board-credentials").hidden = false;

    activateBoard(
        result,
        result.access_code
    );

    $("board-name").value = "";

    message();
    showMenu(false);
    updateLayout();
}


// ==========================================
// LEAVE BOARD
// ==========================================

function leaveBoard() {

    if (!$("board-credentials").hidden) {
        return;
    }

    const allowed = window.dispatchEvent(
        new Event(
            "gr-before-board-leave",
            { cancelable: true }
        )
    );

    if (!allowed) return;

    activeBoard = null;

    try {
        localStorage.removeItem(STORAGE_KEY);
    } catch {}

    $("board-remember").checked = false;
    $("board-code").value = "";

    updateInterface();
    message();
    showMenu(false);

    window.dispatchEvent(
        new CustomEvent("gr-board-changed", {
            detail: null
        })
    );
}


// ==========================================
// COPY CREDENTIALS
// ==========================================

async function copyText(text, button) {

    if (!text) return;

    const original = button.textContent;

    try {

        await navigator.clipboard.writeText(text);

        button.textContent = "Copied!";

    } catch {

        // Manual copy fallback for restricted
        // Discord clipboard permissions.

        window.prompt(
            "Copy this code:",
            text
        );

        return;
    }

    setTimeout(() => {
        button.textContent = original;
    }, 1500);
}


// ==========================================
// EVENT HANDLERS
// ==========================================

$("board-toggle").onclick = () => {

    if (!$("board-credentials").hidden) {
        return;
    }

    showMenu($("board-menu").hidden);
};

$("board-join-tab").onclick = () => {
    selectTab("join");
};

$("board-create-tab").onclick = () => {
    selectTab("create");
};

$("board-join-form").onsubmit = async event => {

    event.preventDefault();

    if (busy) return;

    setBusy(true);
    message("Joining alliance board...");

    try {

        await joinBoard(
            $("board-code").value
        );

    } catch (error) {

        message(error.message, true);

    } finally {

        setBusy(false);
    }
};

$("board-create-form").onsubmit = async event => {

    event.preventDefault();

    if (busy) return;

    setBusy(true);
    message("Creating alliance board...");

    try {

        await createBoard(
            $("board-name").value
        );

    } catch (error) {

        message(error.message, true);

    } finally {

        setBusy(false);
    }
};

$("board-leave").onclick = () => {
    leaveBoard();
};

$("board-remember").onchange = () => {
    rememberBoard();
};

$("board-copy").onclick = () => {

    if (!activeBoard) return;

    copyText(
        activeBoard.access_code,
        $("board-copy")
    );
};

$("copy-access-code").onclick = () => {

    copyText(
        $("created-access-code").value,
        $("copy-access-code")
    );
};

$("copy-owner-key").onclick = () => {

    copyText(
        $("created-owner-key").value,
        $("copy-owner-key")
    );
};

$("board-credentials-done").onclick = () => {

    // Do not retain the owner key in browser storage.

    $("created-access-code").value = "";
    $("created-owner-key").value = "";

    $("board-credentials").hidden = true;

    updateLayout();
};


// ==========================================
// AUTOMATIC RECONNECTION
// ==========================================

async function initialize() {

    updateInterface();

    if (!isDiscord) {

        $("board-status").textContent =
            "Local mode · shared boards require Discord";

        return;
    }

    const saved = readSavedBoard();

    if (!saved) return;

    $("board-remember").checked = true;

    setBusy(true);

    $("board-status").textContent =
        "Reconnecting to alliance...";

    try {

        await joinBoard(saved.access_code);

    } catch (error) {

        updateInterface();
        showMenu(true);

        $("board-code").value =
            saved.access_code;

        message(
            "Could not reconnect: " + error.message,
            true
        );

    } finally {

        setBusy(false);
    }
}

initialize();
