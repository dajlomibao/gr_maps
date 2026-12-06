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
        validateBoard(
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

async function validateBoard(
    interaction,
    env,
    loadBoard,
    code,
    map,
    day
) {
    let content;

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

        const response = await loadBoard(request, env);
        const board = await response.json();

        if (response.status === 401) {
            content = "Invalid alliance access code.";
        } else if (!response.ok || !board.success) {
            content = "Unable to load the alliance board.";
        } else {
            const targets = board.markers.filter(
                marker => marker.marker_type === "target"
            ).length;

            const redX = board.markers.filter(
                marker => marker.marker_type === "red_x"
            ).length;

            content = [
                "**Alliance board verified!**",
                "",
                `Alliance: ${board.board_name}`,
                `Map: ${MAPS[map]}`,
                `Mirage day: ${day}`,
                `Saved territory records: ${board.territories.length}`,
                `Targets: ${targets}`,
                `Red X markers: ${redX}`,
                "",
                "Stage 7A: Database validation successful."
            ].join("\n");
        }
    } catch {
        content = "Unable to load the alliance board. Try again.";
    }

    const endpoint =
        "https://discord.com/api/v10/webhooks/" +
        interaction.application_id + "/" +
        interaction.token + "/messages/@original";

    const response = await fetch(endpoint, {
        method: "PATCH",
        headers: {
            "Content-Type": "application/json"
        },
        body: JSON.stringify({
            content,
            allowed_mentions: { parse: [] }
        })
    });

    if (!response.ok) {
        console.error(
            "Board response failed:",
            response.status
        );
    }
}