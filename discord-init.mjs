import {
    authenticateDiscord,
    isDiscord
} from "./discord-auth.mjs";

const status = document.getElementById("discord-status");

async function initialize() {

    if (!isDiscord) {
        status.textContent = "Local map mode";
        return;
    }

    status.textContent = "Connecting to Discord...";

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
        "Discord connection failed: " + error.message;

        status.style.color = "#ed4245";
    }
}

initialize();
