import { renderBoard } from "./board-renderer.js";
import mapLayout from "../map-layout.json";

const MAPS = {
    goldrush: "Goldrush — Sandy Maze",
    dunerush: "Dunerush — Lost City",
    islandGoldrush: "Goldrush — Island",
    clamTournament: "Dunerush — Clams"
};

function privateMessage(content) {
    return Response.json({
        type: 4,
        data: {
            content,
            flags: 64,
            allowed_mentions: { parse: [] }
        }
    });
}

export function openBoardModal(interaction) {
    const options = Object.fromEntries(
        (interaction.data.options || []).map(
            option => [option.name, option.value]
        )
    );

    const map = options.map || "goldrush";
    const day = options.day ?? 1;

    if (
        !Object.hasOwn(MAPS, map) ||
        !Number.isInteger(day) ||
        day < 1 ||
        day > 6
    ) {
        return privateMessage("Invalid map or Mirage day.");
    }

    return Response.json({
        type: 9,
        data: {
            custom_id: `gr_board:${map}:${day}`,
            title: "View Alliance Board",
            components: [{
                type: 1,
                components: [{
                    type: 4,
                    custom_id: "access_code",
                    label: "Alliance access code",
                    style: 1,
                    placeholder: "GR-...",
                    min_length: 35,
                    max_length: 35,
                    required: true
                }]
            }]
        }
    });
}

export async function submitBoardModal(
    interaction,
    env,
    ctx,
    loadBoard
) {
    const [, map, dayText] =
        interaction.data.custom_id.split(":");

    const day = Number(dayText);

    const fields = interaction.data.components
        .flatMap(row => row.components || []);

    const code = fields.find(
        field => field.custom_id === "access_code"
    )?.value?.trim();

    if (
        !Object.hasOwn(MAPS, map) ||
        !Number.isInteger(day) ||
        day < 1 ||
        day > 6 ||
        !code ||
        !/^GR-[A-F0-9]{32}$/i.test(code)
    ) {
        return privateMessage(
            "Invalid alliance code or map selection."
        );
    }

    ctx.waitUntil(
        generateBoard(
            interaction,
            env,
            loadBoard,
            code,
            map,
            day
        )
    );

    return Response.json({
        type: 5,
        data: { flags: 64 }
    });
}

function webhookUrl(interaction) {
    return (
        "https://discord.com/api/v10/webhooks/" +
        interaction.application_id + "/" +
        interaction.token
    );
}

async function updatePrivate(interaction, content) {
    const response = await fetch(
        webhookUrl(interaction) + "/messages/@original",
        {
            method: "PATCH",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify({
                content,
                allowed_mentions: { parse: [] }
            })
        }
    );

    if (!response.ok) {
        console.error(
            "Private response failed:",
            response.status
        );
    }
}

function formatTimestamp() {
    return new Intl.DateTimeFormat("en-PH", {
        timeZone: "Asia/Manila",
        dateStyle: "medium",
        timeStyle: "short"
    }).format(new Date()) + " PHT";
}

function safeText(value) {
    return String(value)
        .replace(/[\r\n]/g, " ")
        .replace(/([\\`*_~|>])/g, "\\$1");
}

function buildDescription(board, map, day, timestamp) {
    const layout = mapLayout.maps[map];

    const tiles = new Map(
        layout.tiles.map(tile => [
            String(tile.id),
            tile
        ])
    );

    const targets = board.markers
        .filter(marker =>
            marker.marker_type === "target" && marker.priority > 0
        )
        .sort((a, b) => a.priority - b.priority);

    const attacks = board.markers.filter(
        marker => marker.marker_type === "target" && marker.priority === 0
    ).length;

    const redX = board.markers.filter(
        marker => marker.marker_type === "red_x"
    ).length;

    const lines = [
        "**Map:** " + MAPS[map]
    ];

    if (
        map === "goldrush" ||
        map === "dunerush"
    ) {
        lines.push("**Mirage day:** " + day);
    }

    lines.push(
        "**Targets:** " + targets.length,
        "**Attack markers:** " + attacks,
        "**Red X markers:** " + redX,
        "",
        "**Target priorities**"
    );

    if (!targets.length) {
        lines.push("No targets marked.");
    } else {
        for (const marker of targets.slice(0, 20)) {
            const tile = tiles.get(
                String(marker.tile_id)
            );

            lines.push(
                marker.priority + ". " +
                safeText(tile?.type || "Territory") +
                " #" + marker.tile_id
            );
        }

        if (targets.length > 20) {
            lines.push(
                "... and " +
                (targets.length - 20) +
                " more targets."
            );
        }
    }

    lines.push(
        "",
        "**Snapshot:** " + timestamp
    );

    return lines.join("\n");
}

async function postBoard(
    interaction,
    env,
    board,
    map,
    day,
    png,
    timestamp
) {
    if (!env.DISCORD_TOKEN) {
        throw new Error("Discord bot token unavailable");
    }

    const filename = map + "-alliance-board.png";

    const payload = {
        embeds: [{
            title: safeText(board.board_name),
            description: buildDescription(
                board,
                map,
                day,
                timestamp
            ),
            color: 0xE8BD43,
            image: {
                url: "attachment://" + filename
            },
            footer: {
                text:
                    "Goldrush Maps • Saved alliance snapshot"
            }
        }],
        attachments: [{
            id: 0,
            filename
        }],
        allowed_mentions: {
            parse: []
        }
    };

    const form = new FormData();

    form.append(
        "payload_json",
        JSON.stringify(payload)
    );

    const imageBytes = new Uint8Array(png);

    const imageFile = new File(
        [imageBytes],
        filename,
        { type: "image/png" }
    );

    form.append("files[0]", imageFile);

    console.log("Uploading PNG:", imageFile.size, "bytes");

    const response = await fetch(
        "https://discord.com/api/v10/channels/" +
        interaction.channel_id + "/messages",
        {
            method: "POST",
            headers: {
                Authorization:
                    "Bot " + env.DISCORD_TOKEN.trim()
            },
            body: form
        }
    );

    if (!response.ok) {
        console.error(
            "Discord attachment failed:",
            response.status
        );

        throw new Error(
            "Discord upload failed: HTTP " +
            response.status
        );
    }

    const message = await response.json();

    console.log(
        "Discord attachments:",
        JSON.stringify(
            (message.attachments || []).map(a => ({
                filename: a.filename,
                size: a.size,
                content_type: a.content_type,
                width: a.width,
                height: a.height
            }))
        )
    );

    return message;
}

async function generateBoard(
    interaction,
    env,
    loadBoard,
    code,
    map,
    day
) {
    try {
        const request = new Request(
            "https://internal/boards/load",
            {
                method: "POST",
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    access_code: code,
                    map_key: map
                })
            }
        );

        const response = await loadBoard(
            request,
            env
        );

        const board = await response.json();

        if (response.status === 401) {
            await updatePrivate(
                interaction,
                "Invalid alliance access code."
            );
            return;
        }

        if (!response.ok || !board.success) {
            await updatePrivate(
                interaction,
                "Unable to load the alliance board."
            );
            return;
        }

        const timestamp = formatTimestamp();

        await updatePrivate(
            interaction,
            "Alliance verified. Generating map snapshot..."
        );

        const png = await renderBoard(
            env,
            board,
            day
        );

        if (!png || !png.byteLength) {
            throw new Error("Empty screenshot");
        }

        if (png.byteLength > 9 * 1024 * 1024) {
            throw new Error(
                "Screenshot exceeds upload size limit"
            );
        }

        const message = await postBoard(
            interaction,
            env,
            board,
            map,
            day,
            png,
            timestamp
        );

        const messageUrl =
            "https://discord.com/channels/" +
            interaction.guild_id + "/" +
            interaction.channel_id + "/" +
            message.id;

        await updatePrivate(
            interaction,
            "Map snapshot posted successfully!\n" +
            "[View posted map](" + messageUrl + ")"
        );

    } catch (error) {
        console.error(
            "Board generation failed:",
            error.message
        );

        await updatePrivate(
            interaction,
            "Unable to generate or post the map snapshot. " +
            "Please try again later."
        );
    }
}