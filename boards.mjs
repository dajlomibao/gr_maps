// ==========================================
// GOLDRUSH MAPS - ALLIANCE BOARDS
// ==========================================

const $ = id => document.getElementById(id);

const STORAGE_KEY = "gr-board-session:v1";

// Use Discord's proxy only inside the Activity. A copied frame_id
// on GitHub Pages must not accidentally select the Discord API.
const isDiscord =
    window.location.hostname.endsWith(".discordsays.com") ||
    (window.location.hostname !== "dajlomibao.github.io" &&
     new URLSearchParams(window.location.search).has("frame_id"));

const API = isDiscord
    ? "/api"
    : "https://gr-maps.dajlomibao.workers.dev/guest-api";

const GUEST_STORAGE_KEY = "gr-guest-id:v1";
const GUEST_PATTERN = /^guest_[a-f0-9]{32}$/;
let guestId = null;

// This is a device identifier, not a password. The alliance access
// code remains the credential for every shared-board operation.
function getGuestId() {
    if (guestId) return guestId;

    try {
        const saved = localStorage.getItem(GUEST_STORAGE_KEY);
        if (GUEST_PATTERN.test(saved || "")) {
            guestId = saved;
            return guestId;
        }
    } catch {}

    const bytes = crypto.getRandomValues(new Uint8Array(16));
    guestId = "guest_" + Array.from(bytes, byte =>
        byte.toString(16).padStart(2, "0")
    ).join("");

    try {
        localStorage.setItem(GUEST_STORAGE_KEY, guestId);
    } catch {
        // Browsers that block storage can still use the board in this tab.
    }

    return guestId;
}

let activeBoard = null;
let busy = false;


// ==========================================
// API COMMUNICATION
// ==========================================

export async function request(endpoint, payload) {

    if (!isDiscord && endpoint === "/boards/create") {
        throw new Error("Create boards inside the Discord Activity.");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let response;

    try {
        response = await fetch(
            API + endpoint,
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                cache: "no-store",
                signal: controller.signal,
                body: JSON.stringify(isDiscord
                    ? payload
                    : { ...payload, guest_id: getGuestId() })
            }
        );
    } catch (error) {
        if (error.name === "AbortError") {
            throw new Error("Board request timed out. Please try again.");
        }
        throw new Error("Could not connect to the board server. Please try again.");
    } finally {
        // Keep the timeout active until a response body has been read.
        if (!response) clearTimeout(timeout);
    }

    let result;

    try {
        result = await response.json();
    } catch (error) {
        if (error.name === "AbortError") {
            throw new Error("Board request timed out. Please try again.");
        }
        throw new Error(
            "Invalid API response (HTTP " +
            response.status + ")"
        );
    } finally {
        clearTimeout(timeout);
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

    const joining = !isDiscord || tab === "join";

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
            isDiscord ? "Not connected to an alliance"
                : "Guest mode · Join an alliance";

        $("board-toggle").textContent =
            "Alliance Boards";

        $("discord-status").textContent =
            isDiscord ? "Local map mode" : "Guest mode";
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
        // Guests can join, view and edit the same shared boards.
        $("board-create-tab").hidden = true;
        $("board-create-tab").style.display = "none";
        selectTab("join");
        const info = $("board-guest-info");
        if (info) {
            info.hidden = false;
            info.textContent = "Guest access · Guest ID: " + getGuestId();
        }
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
