import {
    authenticateDiscord,
    isDiscord
} from "./discord-auth.mjs?v=5";

const status = document.getElementById("discord-status");

async function initialize() {

    if (!isDiscord) {
        status.textContent = "Local map mode (v5)";
        return;
    }

    status.textContent = "Connecting to Discord (v5)...";

    try {

        const session = await authenticateDiscord();

        if (!session) {
            throw new Error("No Discord session");
        }

        status.textContent =
            "Connected as " +
            (session.user.global_name ||
             session.user.username);

        status.style.color = "#57f287";

    } catch (error) {

        console.error("Discord authentication:", error);

        status.textContent =
            "Connection failed (v5): " +
            (error?.message || String(error));

        status.style.color = "#ed4245";
    }
}

initialize();
