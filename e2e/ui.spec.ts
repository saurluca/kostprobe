import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { serveUi } from "../packages/kostprobe/src/daemon/ui.ts";

// The review UI against a stub daemon API (the real routes land with P1-7/8). Needs `bun run build`.
const TOKEN = "t".repeat(43);
const RID = "r-20261220-k3f7qa";
const posted: unknown[] = [];
const servers: Server[] = [];

const listen = async (s: Server): Promise<string> => {
  servers.push(s);
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};
const body = async (req: IncomingMessage): Promise<unknown> => {
  let s = "";
  for await (const c of req) s += String(c);
  return JSON.parse(s);
};

let base: string;
test.beforeAll(async () => {
  const proto = await listen(
    createServer((req, res) => {
      res.writeHead(200, {
        "content-type": "text/html",
        "content-security-policy": "sandbox allow-scripts; connect-src 'none'",
      });
      res.end(`<!doctype html><body style="margin:0;font:24px sans-serif"><h1>${req.url}</h1>`);
    }),
  );
  const round = {
    schemaVersion: 1,
    id: RID,
    createdAt: "2026-12-20T10:00:00.000Z",
    status: "open",
    title: "Settings layout",
    brief: "Which settings layout reads fastest on a phone?",
    baseVersion: 1,
    items: [
      { id: "a", label: "Cards", bet: "Grouped cards feel calmer", files: {}, entry: "settings" },
      { id: "b", label: "List", bet: "A flat list scans faster", files: {}, entry: "settings" },
    ],
    recommended: "a",
    sessionLabel: "claude-code · feature/settings",
  };
  base = await listen(
    createServer((req, res) => {
      const path = new URL(req.url ?? "/", "http://x").pathname;
      const json = (status: number, b: unknown) =>
        res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(b));
      if (path.startsWith("/api/") || path === "/events") {
        if (req.headers.authorization !== `Bearer ${TOKEN}`) return json(401, { ok: false });
        if (path === "/events") return res.writeHead(200).write(": connected\n\n");
        if (path === "/api/rules") return json(200, { projects: [] });
        if (path === "/api/rounds")
          return json(200, {
            rounds: [{ ...round, items: undefined, projectId: "p1", project: "demo-app" }],
          });
        if (path === `/api/rounds/p1/${RID}` && req.method === "GET")
          return json(200, {
            round,
            summary: { votes: {}, reasons: [], answers: {} },
            guestVotes: [],
            project: "demo-app",
            viewport: { width: 390, height: 844 },
            prototypes: { current: `${proto}/p/current`, a: `${proto}/p/a`, b: `${proto}/p/b` },
          });
        if (path === `/api/rounds/p1/${RID}/events`)
          return void body(req).then((b) => {
            posted.push(b);
            json(200, { ok: true });
          });
        return json(404, { ok: false });
      }
      void serveUi(res, path, proto).then((hit) => hit || json(404, { ok: false }));
    }),
  );
});
test.afterAll(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

test("inbox to submit, keyboard only", async ({ page }) => {
  posted.length = 0;
  const problems: string[] = [];
  page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
  page.on("pageerror", (e) => problems.push(e.message));

  await page.goto(`${base}/#t=${TOKEN}`);
  await expect(page).toHaveURL(`${base}/`); // The token left the URL.
  await expect(page.getByText("demo-app · claude-code · feature/settings")).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("inbox.png") });
  await page.getByRole("link", { name: /Settings layout/ }).click();
  await expect(page.getByText("Which settings layout reads fastest")).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(3);
  await expect(page.frameLocator('iframe[title="Prototype: List"]').locator("h1")).toHaveText(
    "/p/b",
  );
  await expect(page.getByText("Agent's pick")).toBeVisible();

  const order = await page
    .locator("section[aria-labelledby]")
    .evaluateAll((els) => els.map((e) => e.getAttribute("aria-labelledby")));
  await page.keyboard.press(String(order.indexOf("col-b") + 1));
  await page.keyboard.press("Enter");
  await expect(page.getByText("Pick: List")).toBeVisible();
  await expect(page.getByRole("radio", { name: "Refine" })).toBeChecked();
  await page.keyboard.press("r");
  await page.keyboard.type("Calmer, easier to scan");
  await page
    .locator("section[aria-labelledby=col-b]")
    .getByRole("button", { name: "Love it" })
    .click();
  await page.screenshot({ path: test.info().outputPath("round.png"), fullPage: true });
  await page.keyboard.press("Control+Enter");

  await expect(page.getByText("Sent to your agent")).toBeVisible();
  expect(posted).toEqual([
    { type: "reason", itemId: "b", chips: ["love-it"], note: "Calmer, easier to scan" },
    { type: "pick", itemId: "b" },
    { type: "submit", direction: "refine" },
  ]);
  expect(problems).toEqual([]); // Includes CSP violations of the UI's own CSP.
});
