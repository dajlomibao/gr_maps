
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

        // Explicitly set the map dimensions.
        const dimensions = await page.evaluate(() => {
            const svg = document.querySelector(
                ".territory-map"
            );

            if (!svg) {
                throw new Error("SVG map not found");
            }

            const vb = svg.viewBox.baseVal;

            if (!vb.width || !vb.height) {
                throw new Error("Invalid SVG viewBox");
            }

            const scale =
                2400 / Math.max(vb.width, vb.height);

            const width = Math.round(
                vb.width * scale
            );

            const height = Math.round(
                vb.height * scale
            );

            document.documentElement.style.cssText =
                "margin:0;" +
                "padding:0;" +
                "overflow:hidden;";

            document.body.style.cssText =
                "margin:0;" +
                "padding:0;" +
                "display:block;" +
                "overflow:hidden;" +
                "background:#ffffff;";

            svg.style.cssText =
                "display:block;" +
                "width:" + width + "px !important;" +
                "height:" + height + "px !important;" +
                "max-width:none !important;" +
                "max-height:none !important;" +
                "transform:none !important;";

            svg.setAttribute(
                "width",
                String(width)
            );

            svg.setAttribute(
                "height",
                String(height)
            );

            const rect = svg.getBoundingClientRect();

            return {
                width,
                height,
                actualWidth: rect.width,
                actualHeight: rect.height,
                images: svg.querySelectorAll("image").length
            };
        });

        console.log(
            "Map dimensions:",
            JSON.stringify(dimensions)
        );

        // Resize the browser to match the map.
        await page.setViewport({
            width: dimensions.width,
            height: dimensions.height,
            deviceScaleFactor: 1
        });

        // Allow the browser to finish repainting.
        await page.evaluate(() =>
            new Promise(resolve => {
                requestAnimationFrame(() => {
                    requestAnimationFrame(resolve);
                });
            })
        );

        // Capture the viewport instead of the SVG element.
        const screenshot = await page.screenshot({
            type: "png",
            encoding: "binary",
            clip: {
                x: 0,
                y: 0,
                width: dimensions.width,
                height: dimensions.height
            }
        });

        const png = new Uint8Array(screenshot);

        console.log(
            "PNG size:",
            png.byteLength
        );

        console.log(
            "PNG signature:",
            Array.from(png.slice(0, 8))
        );

        if (png.byteLength < 1024) {
            throw new Error(
                "Screenshot is unexpectedly small"
            );
        }

        const pngHeader = new DataView(
            png.buffer,
            png.byteOffset,
            png.byteLength
        );

        console.log(
            "PNG dimensions:",
            pngHeader.getUint32(16),
            pngHeader.getUint32(20)
        );

        return png;

    } finally {
        await browser.close();
    }
}
