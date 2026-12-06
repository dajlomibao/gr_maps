const CLIENT_ID = "1578962170446745790";

export let discordSdk = null;
export let discordAuth = null;
export let discordGuildId = null;

export const isDiscord = new URLSearchParams(
    window.location.search
).has("frame_id");

export async function authenticateDiscord() {

    if (!isDiscord) {
        return null;
    }

    const status = document.getElementById("discord-status");

    const { DiscordSDK } = await import(
        "./discord-sdk.mjs"
    );

    discordSdk = new DiscordSDK(CLIENT_ID);

    status.textContent = "Waiting for Discord...";
    await discordSdk.ready();

    status.textContent = "Authorizing Discord user...";

    let code;

    try {
        const result = await discordSdk.commands.authorize({
            client_id: CLIENT_ID,
            response_type: "code",
            state: "",
            prompt: "none",
            scope: ["identify"]
        });

        code = result.code;

    } catch (error) {
        throw new Error(
            "Authorization: " + error.message
        );
    }

    status.textContent = "Exchanging Discord token...";

    const response = await fetch("/api/token", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ code })
    });

    if (!response.ok) {
        const details = await response.json()
            .catch(() => ({}));

        throw new Error(
            "Token exchange: " +
            (details.error || "HTTP " + response.status) +
            " — " +
            (details.description || "No details")
        );
    }

    const { access_token } = await response.json();

    status.textContent = "Authenticating Discord user...";

    try {
        discordAuth =
            await discordSdk.commands.authenticate({
                access_token
            });

    } catch (error) {
        throw new Error(
            "Authentication: " + error.message
        );
    }

    if (!discordAuth) {
        throw new Error("Discord authentication failed");
    }

    discordGuildId = discordSdk.guildId;

    return {
        user: discordAuth.user,
        guildId: discordGuildId,
        accessToken: access_token
    };
}
