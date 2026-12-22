import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { connectCloudflare, shippedWorker } from "../src/connect.ts";
import { run } from "../src/main.ts";
import { type Keychain, readShareTarget, shareFilePath } from "../src/share-target.ts";

const API = "https://api.cloudflare.com/client/v4";
const TOKEN = "good-token";
const ACCOUNT = "acc1";
const SCRIPT = "export default { fetch() { return new Response('ok') } }";

/** A tiny in-memory Cloudflare account. */
let cf: {
  accounts: { id: string; name: string }[];
  subdomain: string | null;
  dbs: { uuid: string; name: string }[];
  dbCreates: number;
  uploads: { metadata: Record<string, unknown>; script: string }[];
  subdomainEnabled: boolean;
};
const ok = (result: unknown) => HttpResponse.json({ success: true, errors: [], result });
const authed = (request: Request) => request.headers.get("authorization") === `Bearer ${TOKEN}`;
const deny = () =>
  HttpResponse.json(
    { success: false, errors: [{ code: 1000, message: "Invalid API Token" }] },
    { status: 401 },
  );

const server = setupServer(
  http.all(`${API}/*`, ({ request }) => (authed(request) ? undefined : deny())),
  http.get(`${API}/accounts`, () => ok(cf.accounts)),
  http.get(`${API}/accounts/:acc/workers/subdomain`, () =>
    cf.subdomain
      ? ok({ subdomain: cf.subdomain })
      : HttpResponse.json(
          { success: false, errors: [{ code: 10007, message: "not found" }] },
          { status: 404 },
        ),
  ),
  http.get(`${API}/accounts/:acc/d1/database`, ({ request }) => {
    const name = new URL(request.url).searchParams.get("name");
    return ok(cf.dbs.filter((d) => d.name === name));
  }),
  http.post(`${API}/accounts/:acc/d1/database`, async ({ request }) => {
    const { name } = (await request.json()) as { name: string };
    const db = { uuid: `db-${++cf.dbCreates}`, name };
    cf.dbs.push(db);
    return ok(db);
  }),
  http.put(`${API}/accounts/:acc/workers/scripts/kostprobe`, async ({ request }) => {
    const form = await request.formData();
    const metadata = form.get("metadata");
    const script = form.get("worker.js");
    if (!(metadata instanceof Blob) || !(script instanceof Blob))
      return HttpResponse.json(
        { success: false, errors: [{ message: "bad form" }] },
        { status: 400 },
      );
    cf.uploads.push({ metadata: JSON.parse(await metadata.text()), script: await script.text() });
    return ok({ id: "kostprobe" });
  }),
  http.post(`${API}/accounts/:acc/workers/scripts/kostprobe/subdomain`, async ({ request }) => {
    cf.subdomainEnabled = ((await request.json()) as { enabled: boolean }).enabled;
    return ok({ enabled: cf.subdomainEnabled });
  }),
);

function memoryKeychain(): Keychain & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    get: async (name) => store.get(name) ?? null,
    set: async (name, value) => {
      store.set(name, value);
    },
  };
}
const brokenKeychain: Keychain = {
  get: () => Promise.reject(new Error("no secret service")),
  set: () => Promise.reject(new Error("no secret service")),
};

let home: string;
let log: { out: string; err: string };
const opts = (over: Partial<Parameters<typeof connectCloudflare>[0]> = {}) => ({
  home,
  env: { CLOUDFLARE_API_TOKEN: TOKEN },
  out: (s: string) => {
    log.out += s;
  },
  err: (s: string) => {
    log.err += s;
  },
  script: async () => SCRIPT,
  ...over,
});

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => server.resetHandlers());
afterAll(() => server.close());
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "kp-connect-"));
  log = { out: "", err: "" };
  cf = {
    accounts: [{ id: ACCOUNT, name: "Mine" }],
    subdomain: "me",
    dbs: [],
    dbCreates: 0,
    uploads: [],
    subdomainEnabled: false,
  };
});

describe("kostprobe connect cloudflare", () => {
  it("accepts `errors: null` in a successful reply", async () => {
    server.use(
      http.get(`${API}/accounts`, () =>
        HttpResponse.json({ success: true, errors: null, result: cf.accounts }),
      ),
    );
    await expect(connectCloudflare(opts({ keychain: memoryKeychain() }))).resolves.toMatchObject({
      accountId: ACCOUNT,
    });
  });

  it("provisions the Worker and D1 once and stores the token in the keychain", async () => {
    const keychain = memoryKeychain();
    const target = await connectCloudflare(opts({ keychain }));

    expect(target).toEqual({
      adapter: "cloudflare",
      accountId: ACCOUNT,
      workerName: "kostprobe",
      workerUrl: "https://kostprobe.me.workers.dev",
      d1DatabaseId: "db-1",
      ownerSecret: expect.stringMatching(/^[\w-]{43}$/),
      apiToken: TOKEN,
    });
    expect(cf.uploads).toEqual([
      {
        script: SCRIPT,
        metadata: {
          main_module: "worker.js",
          compatibility_date: expect.any(String),
          bindings: [
            { type: "d1", name: "DB", id: "db-1" },
            { type: "secret_text", name: "OWNER_SECRET", text: target.ownerSecret },
          ],
        },
      },
    ]);
    expect(cf.subdomainEnabled).toBe(true);
    expect(keychain.store.get("cloudflare-api-token")).toBe(TOKEN);
    expect(log.out).toMatch("https://kostprobe.me.workers.dev");

    const file = JSON.parse(await readFile(shareFilePath(home), "utf8")) as Record<string, unknown>;
    expect(file).not.toHaveProperty("apiToken");
    if (process.platform !== "win32") {
      expect((await stat(shareFilePath(home))).mode & 0o777).toBe(0o600);
      expect((await stat(home)).mode & 0o777).toBe(0o700);
    }
    await expect(readShareTarget(home, keychain)).resolves.toEqual(target);
  });

  it("is idempotent: a re-run reuses the database, owner secret and stored token", async () => {
    const keychain = memoryKeychain();
    const first = await connectCloudflare(opts({ keychain }));
    // No token in the env this time: the keychain has it.
    const second = await connectCloudflare(opts({ keychain, env: {} }));

    expect(second).toEqual(first);
    expect(cf.dbCreates).toBe(1);
    expect(cf.dbs).toHaveLength(1);
    expect(cf.uploads).toHaveLength(2);
    expect(cf.uploads[1]).toEqual(cf.uploads[0]);
  });

  it("rejects a bad token and stores nothing", async () => {
    const keychain = memoryKeychain();
    await expect(
      connectCloudflare(opts({ keychain, env: { CLOUDFLARE_API_TOKEN: "bad" } })),
    ).rejects.toMatchObject({
      code: "E_SHARE",
      hint: expect.stringContaining("CLOUDFLARE_API_TOKEN"),
    });
    expect(keychain.store.size).toBe(0);
    expect(cf.uploads).toHaveLength(0);
    await expect(readShareTarget(home, keychain)).rejects.toMatchObject({
      code: "E_NO_SHARE_ADAPTER",
    });
  });

  it("falls back to share.json (0600) without a keychain, with a warning", async () => {
    const target = await connectCloudflare(opts({ keychain: brokenKeychain }));
    expect(log.err).toMatch(/No OS keychain/);
    const file = JSON.parse(await readFile(shareFilePath(home), "utf8")) as Record<string, unknown>;
    expect(file.apiToken).toBe(TOKEN);
    await expect(readShareTarget(home, brokenKeychain)).resolves.toEqual(target);
    // A re-run finds the token in the file.
    await expect(connectCloudflare(opts({ keychain: brokenKeychain, env: {} }))).resolves.toEqual(
      target,
    );
  });

  it("asks for the token on a TTY when none is given", async () => {
    const keychain = memoryKeychain();
    const asked: string[] = [];
    const secret = async (q: string) => {
      asked.push(q);
      return ` ${TOKEN}\n`;
    };
    await connectCloudflare(opts({ keychain, env: {}, secret }));
    expect(asked).toEqual(["Cloudflare API token: "]);
    expect(keychain.store.get("cloudflare-api-token")).toBe(TOKEN);
  });

  it("fails without a TTY and without a token", async () => {
    await expect(
      connectCloudflare(opts({ keychain: memoryKeychain(), env: {} })),
    ).rejects.toMatchObject({
      code: "E_SHARE",
      message: "No Cloudflare API token given.",
    });
  });

  it("needs CLOUDFLARE_ACCOUNT_ID when the token sees several accounts", async () => {
    cf.accounts.push({ id: "acc2", name: "Other" });
    await expect(connectCloudflare(opts({ keychain: memoryKeychain() }))).rejects.toMatchObject({
      code: "E_SHARE",
      hint: expect.stringContaining("acc2 (Other)"),
    });
    const target = await connectCloudflare(
      opts({
        keychain: memoryKeychain(),
        env: { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: "acc2" },
      }),
    );
    expect(target.accountId).toBe("acc2");
    await expect(
      connectCloudflare(
        opts({
          keychain: memoryKeychain(),
          env: { CLOUDFLARE_API_TOKEN: TOKEN, CLOUDFLARE_ACCOUNT_ID: "nope" },
        }),
      ),
    ).rejects.toMatchObject({ code: "E_SHARE", message: expect.stringContaining("nope") });
  });

  it("fails with a hint when the account has no workers.dev subdomain", async () => {
    cf.subdomain = null;
    await expect(connectCloudflare(opts({ keychain: memoryKeychain() }))).rejects.toMatchObject({
      code: "E_SHARE",
      message: expect.stringContaining("workers.dev"),
    });
  });

  it("reports a failing API call with its endpoint", async () => {
    server.use(
      http.post(`${API}/accounts/:acc/d1/database`, () =>
        HttpResponse.json({ success: false, errors: [{ message: "quota" }] }, { status: 500 }),
      ),
    );
    await expect(connectCloudflare(opts({ keychain: memoryKeychain() }))).rejects.toMatchObject({
      code: "E_SHARE",
      message: expect.stringMatching(
        /POST \/accounts\/acc1\/d1\/database failed \(HTTP 500\): quota/,
      ),
    });
  });

  it("names a missing permission on 403", async () => {
    server.use(
      http.put(
        `${API}/accounts/:acc/workers/scripts/kostprobe`,
        () => new HttpResponse(null, { status: 403 }),
      ),
    );
    await expect(connectCloudflare(opts({ keychain: memoryKeychain() }))).rejects.toMatchObject({
      code: "E_SHARE",
      message: expect.stringContaining("lacks a permission"),
    });
  });
});

describe("readShareTarget", () => {
  it("is E_NO_SHARE_ADAPTER before connect", async () => {
    await expect(readShareTarget(home, memoryKeychain())).rejects.toMatchObject({
      code: "E_NO_SHARE_ADAPTER",
      hint: expect.stringContaining("kostprobe connect cloudflare"),
    });
  });

  it("is E_NO_SHARE_ADAPTER when the keychain lost the token", async () => {
    await connectCloudflare(opts({ keychain: memoryKeychain() }));
    await expect(readShareTarget(home, memoryKeychain())).rejects.toMatchObject({
      code: "E_NO_SHARE_ADAPTER",
    });
  });
});

describe("shippedWorker", () => {
  it("is E_NOT_FOUND when the package has no Worker bundle (source tree)", async () => {
    await expect(shippedWorker()).rejects.toMatchObject({ code: "E_NOT_FOUND" });
  });
});

describe("run connect", () => {
  const io = () => {
    const o = { out: "", err: "" };
    return {
      o,
      io: {
        env: { KOSTPROBE_HOME: home },
        cliPath: "",
        out: (s: string) => {
          o.out += s;
        },
        err: (s: string) => {
          o.err += s;
        },
      },
    };
  };

  it("rejects other adapters and a missing one with exit code 2", async () => {
    const a = io();
    expect(await run(["connect", "vercel"], a.io)).toBe(2);
    expect(a.o.err).toMatch(/not available yet/);
    const b = io();
    expect(await run(["connect"], b.io)).toBe(2);
    expect(b.o.err).toMatch(/Usage: kostprobe connect cloudflare/);
  });

  it("runs connect cloudflare", async () => {
    // No token and no TTY: fails before touching the keychain or the network.
    const t = io();
    await expect(run(["connect", "cloudflare"], t.io)).rejects.toMatchObject({ code: "E_SHARE" });
  });
});
