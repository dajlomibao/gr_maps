import puppeteer from "@cloudflare/puppeteer";

const MAP_URL =
    "https://dajlomibao.github.io/gr_maps/";

export async function renderBoard(
    env,
    board,
    day = 1
) {
    if (!env.BROWSER) {
        throw new Error("Browser binding unavailable");
    }

    const browser = await puppeteer.launch(env.BROWSER);

    try {
        const page = await browser.newPage();

        await page.setViewport({
            width: 3400,
            height: 3400,
            deviceScaleFactor: 1
        });

        await page.emulateMediaFeatures([
            {
                name: "prefers-reduced-motion",
                value: "reduce"
            }
        ]);

        await page.goto(
            MAP_URL + "snapshot.html",
            {
                waitUntil: "networkidle0",
                timeout: 30000
            }
        );

        await page.waitForFunction(
            () => typeof window.renderSnapshot === "function",
            { timeout: 20000 }
        );

        await page.evaluate(
            async (snapshot, selectedDay) => {
                await window.renderSnapshot(
                    snapshot,
                    selectedDay
                );
            },
            {
                map_key: board.map_key,
                territories: board.territories,
                markers: board.markers
            },
            day
        );

        await page.waitForNetworkIdle({
            idleTime: 750,
            timeout: 20000
        });

        await page.evaluate(async () => {
            await document.fonts.ready;
        });

        const map = await page.$(".territory-map");

        if (!map) {
            throw new Error("Map rendering failed");
        }

        const screenshot = await map.screenshot({
            type: "png",
            encoding: "binary"
        });

        const png = new Uint8Array(screenshot);

        console.log("PNG size:", png.byteLength);
        console.log("PNG signature:", Array.from(png.slice(0, 8)));

        return png;

    } finally {
        await browser.close();
    }
}