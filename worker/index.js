const APPLICATION_ID = "1578962170446745790";

const PUBLIC_KEY =
    "23e4d167ddd85b64d897519d826b58cd88324fa3968766a65c436d0a6c42b9c4";

const MAP_URL = "https://dajlomibao.github.io/gr_maps/";

const encoder = new TextEncoder();

function hexToBytes(hex) {
    return Uint8Array.from(
        hex.match(/.{2}/g).map(byte => parseInt(byte, 16))
    );
}

async function verifyDiscordRequest(request, body) {
    const signature = request.headers.get("X-Signature-Ed25519");
    const timestamp = request.headers.get("X-Signature-Timestamp");

    if (!signature || !timestamp) return false;

    if (!/^[0-9a-f]{128}$/i.test(signature)) return false;

    try {
        const key = await crypto.subtle.importKey(
            "raw",
            hexToBytes(PUBLIC_KEY),
            { name: "Ed25519" },
            false,
            ["verify"]
        );

        return await crypto.subtle.verify(
            "Ed25519",
            key,
            hexToBytes(signature),
            encoder.encode(timestamp + body)
        );
    } catch {
        return false;
    }
}

function json(data, status = 200) {
    return Response.json(data, { status });
}

function mapResponse(mode) {
    const buttons = [];

    if (!mode || mode === "goldrush") {
        buttons.push({
            type: 2,
            style: 5,
            label: "Open Goldrush",
            emoji: { name: "🏆" },
            url: MAP_URL + "?mode=goldrush"
        });
    }

    if (!mode || mode === "dunerush") {
        buttons.push({
            type: 2,
            style: 5,
            label: "Open Dunerush",
            emoji: { name: "🏜️" },
            url: MAP_URL + "?mode=dunerush"
        });
    }

    return json({
        type: 4,
        data: {
            embeds: [{
                title: "Alliance Territory Planner",
                description:
                    "Plan territory assignments, manage team colors, " +
                    "and explore the battlefield.\n\n" +
                    "Select a map below to begin.",
                color: 0xD4AF37,
                footer: {
                    text: "Goldrush Maps | Territory Planning"
                }
            }],
            components: [{
                type: 1,
                components: buttons
            }]
        }
    });
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

                // Temporary slash command registration
        if (url.pathname === "/register") {
            if (request.method !== "POST") {
                return new Response("Method Not Allowed", {
                    status: 405
                });
            }

            if (
                !env.SETUP_KEY ||
                request.headers.get("Authorization") !==
                    `Bearer ${env.SETUP_KEY}`
            ) {
                return new Response("Unauthorized", {
                    status: 401
                });
            }

            if (!env.DISCORD_TOKEN) {
                return json({
                    error: "DISCORD_TOKEN secret is missing"
                }, 500);
            }

            const GUILD_ID = "1544073416582107168";

            const commands = [
                {
                    name: "map",
                    description: "Open the territory planner"
                },
                {
                    name: "goldrush",
                    description: "Open the Goldrush map"
                },
                {
                    name: "dunerush",
                    description: "Open the Dunerush map"
                },
                {
                    name: "ping",
                    description: "Check if the bot is working"
                },
                {
                    name: "help",
                    description: "Show available commands"
                }
            ];

            const response = await fetch(
                `https://discord.com/api/v10/applications/${APPLICATION_ID}/guilds/${GUILD_ID}/commands`,
                {
                    method: "PUT",
                    headers: {
                        "Authorization": `Bot ${env.DISCORD_TOKEN}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify(commands)
                }
            );

            return json({
                success: response.ok,
                status: response.status,
                result: await response.json()
            }, response.ok ? 200 : 502);
        }

        if (request.method === "GET" && url.pathname === "/") {
            return json({
                status: "online",
                application: "Goldrush Maps",
                application_id: APPLICATION_ID,
                map: MAP_URL
            });
        }

        if (url.pathname !== "/interactions") {
            return new Response("Not Found", { status: 404 });
        }

        if (request.method !== "POST") {
            return new Response("Method Not Allowed", { status: 405 });
        }

        const body = await request.text();

        if (!(await verifyDiscordRequest(request, body))) {
            return new Response("Invalid signature", { status: 401 });
        }

        let interaction;

        try {
            interaction = JSON.parse(body);
        } catch {
            return new Response("Invalid JSON", { status: 400 });
        }

        // Discord endpoint verification
        if (interaction.type === 1) {
            return json({ type: 1 });
        }

        // Slash commands
        if (interaction.type === 2) {
            switch (interaction.data.name) {
                case "ping":
                    return json({
                        type: 4,
                        data: {
                            content: "Goldrush Maps is online!"
                        }
                    });

                case "map":
                    return mapResponse();

                case "goldrush":
                    return mapResponse("goldrush");

                case "dunerush":
                    return mapResponse("dunerush");

                case "help":
                    return json({
                        type: 4,
                        data: {
                            content:
                                "**Goldrush Maps Commands**\n" +
                                "`/map` - Choose a map\n" +
                                "`/goldrush` - Open Goldrush\n" +
                                "`/dunerush` - Open Dunerush\n" +
                                "`/ping` - Check bot status\n" +
                                "`/help` - Show commands"
                        }
                    });

                default:
                    return json({
                        type: 4,
                        data: {
                            content: "Unknown command.",
                            flags: 64
                        }
                    });
            }
        }

        return new Response("Unsupported interaction", {
            status: 400
        });
    }
};
