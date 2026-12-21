import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { findBrowser } from "../../src/browser.ts";
import { tools } from "../../src/schema/tools.ts";
import { linkNodeModules } from "../helpers/link.ts";
import { type Harness, harness } from "../helpers/mcp.ts";

const FIXTURES = join(import.meta.dirname, "../../../../fixtures");
const browser = await findBrowser();
if (!browser) console.warn("screenshot tests skipped: no Chrome, Chromium or headless shell found");

type Reply = Awaited<ReturnType<Harness["call"]>>;
const errorOf = (r: Reply) => {
  expect(r.isError).toBe(true);
  return r.structuredContent as { code: string; message: string; hint: string };
};

/** The image block's PNG and the `{ width, height }` the tool reports. */
function shot(r: Reply) {
  expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
  const [image, text] = r.content as { type: string; data?: string; mimeType?: string }[];
  expect(image).toMatchObject({ type: "image", mimeType: "image/png" });
  expect(text?.type).toBe("text");
  const png = Buffer.from(image?.data ?? "", "base64");
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  return { png, ...tools.screenshot.output.parse(r.structuredContent) };
}

describe.skipIf(!browser)("screenshot", () => {
  let h: Harness;
  let site: Server;
  let sitePort: number;
  beforeAll(async () => {
    h = await harness();
    await linkNodeModules(join(FIXTURES, "tw4-latest/node_modules"), h.root);
    await h.put("src/app.css", '@import "tailwindcss";\n');
    const w = await h.call("twin_write", {
      files: [{ path: "screens/home.html", html: '<h1 class="p-4 text-2xl">Home</h1>' }],
    });
    expect(w.isError).toBeFalsy();
    site = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" }).end("<h1>My app</h1>");
    });
    await new Promise<void>((ok) => site.listen(0, "127.0.0.1", ok));
    sitePort = (site.address() as AddressInfo).port;
  }, 30_000);
  afterAll(async () => {
    site?.close();
    await h?.close();
  });

  it("captures a twin screen at the project's viewport", async () => {
    const r = shot(await h.call("screenshot", { target: { path: "screens/home.html" } }));
    expect([r.width, r.height]).toEqual([390, 844]);
    expect([r.png.readUInt32BE(16), r.png.readUInt32BE(20)]).toEqual([390, 844]);
  }, 30_000);

  it("captures a round item's entry screen", async () => {
    const s = await h.call("start_round", {
      title: "Title",
      brief: "Which title?",
      items: [
        {
          id: "a",
          label: "Big",
          bet: "Bigger is clearer",
          entry: "home",
          files: [{ path: "screens/home.html", html: '<h1 class="p-8 text-4xl">Home</h1>' }],
        },
      ],
      recommended: "a",
    });
    const { roundId } = tools.start_round.output.parse(s.structuredContent);
    const r = shot(await h.call("screenshot", { target: { roundId, itemId: "a" } }));
    expect(r.width).toBe(390);
    expect(errorOf(await h.call("screenshot", { target: { roundId, itemId: "b" } })).code).toBe(
      "E_SCHEMA",
    );
  }, 30_000);

  it("captures a 127.0.0.1 and a localhost URL at the given viewport", async () => {
    const viewport = { width: 320, height: 200, deviceScaleFactor: 2 };
    for (const host of ["127.0.0.1", "localhost"]) {
      const url = `http://${host}:${sitePort}/`;
      const r = shot(await h.call("screenshot", { target: { url }, viewport }));
      expect([r.width, r.height]).toEqual([640, 400]);
    }
  }, 30_000);

  it("reports a missing screen and an unreachable app", async () => {
    const missing = await h.call("screenshot", { target: { path: "screens/nope.html" } });
    expect(errorOf(missing).code).toBe("E_NOT_FOUND");
    const block = await h.call("screenshot", { target: { path: "blocks/card.html" } });
    expect(errorOf(block).code).toBe("E_SCHEMA");
    const down = await h.call("screenshot", { target: { url: "http://127.0.0.1:1/" } });
    expect(errorOf(down)).toMatchObject({ code: "E_NOT_FOUND", hint: /running/ });
  }, 30_000);
});

describe("screenshot without a browser", () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness({ browser: async () => undefined });
  });
  afterAll(() => h.close());

  it("answers E_BROWSER pointing to kostprobe doctor", async () => {
    const e = errorOf(await h.call("screenshot", { target: { url: "http://127.0.0.1:1/" } }));
    expect(e.code).toBe("E_BROWSER");
    expect(e.hint).toContain("kostprobe doctor");
  });

  it("only opens local URLs", async () => {
    for (const url of ["https://example.com/", "http://10.0.0.1/", "file:///etc/passwd"]) {
      const e = errorOf(await h.call("screenshot", { target: { url } }));
      expect(e.code, url).toBe("E_SCHEMA");
    }
  });
});
