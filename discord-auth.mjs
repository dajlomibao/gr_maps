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

    const { DiscordSDK } = await import(
        "./discord-sdk.mjs"
    );

    discordSdk = new DiscordSDK(CLIENT_ID);

    await discordSdk.ready();

    const { code } =
    await discordSdk.commands.authorize({
        client_id: CLIENT_ID,
        response_type: "code",
        redirect_uri: "https://1578962170446745790.discordsays.com",
        state: "",
        prompt: "none",
        scope: [
            "identify"
        ]
    });

    const response = await fetch("/api/token", {
        method: "POST",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({ code })
    });

    if (!response.ok) {
        throw new Error(
            "Token exchange failed (HTTP " +
            response.status + ")"
        );
    }

    const { access_token } = await response.json();

    discordAuth =
        await discordSdk.commands.authenticate({
            access_token
        });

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
