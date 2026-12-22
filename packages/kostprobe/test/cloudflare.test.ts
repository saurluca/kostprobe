import { describe, expect, it } from "vitest";
import { assetHash, deployAssets } from "../src/daemon/cloudflare.ts";
import { KpError } from "../src/errors.ts";

const TARGET = { accountId: "acc", workerName: "kostprobe", apiToken: "tok" };
const files = [
  { path: "/t/a/screens/home.html", data: Buffer.from("<p>same</p>") },
  { path: "/t/b/screens/home.html", data: Buffer.from("<p>same</p>") },
  { path: "/t/a/assets/x.svg", data: Buffer.from("<svg/>") },
];
const envelope = (result: unknown, status = 200) =>
  Response.json({ success: status < 400, errors: [], result }, { status });

function formOf(init: RequestInit | undefined): FormData {
  if (!(init?.body instanceof FormData)) throw new Error("expected a multipart body");
  return init.body;
}
const metadataOf = async (init: RequestInit | undefined) =>
  JSON.parse(await (formOf(init).get("metadata") as Blob).text());

/** A fake Cloudflare API that records each call and answers from `answer`. */
function fake(answer: (url: string, init: RequestInit) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer(url, init);
  }) as typeof fetch;
  return { calls, fetchFn };
}

describe("deployAssets", () => {
  it("uploads each missing content once, then deploys the script keeping connect's bindings", async () => {
    const svg = assetHash(Buffer.from("<svg/>"));
    const { calls, fetchFn } = fake((url) =>
      url.endsWith("/assets-upload-session")
        ? envelope({ jwt: "s", buckets: [[svg]] })
        : url.includes("/assets/upload")
          ? envelope({ jwt: "done" }, 201)
          : envelope({}),
    );
    const { uploaded } = await deployAssets(TARGET, files, "export default {}", { fetch: fetchFn });
    expect(uploaded).toBe(1);
    const manifest = JSON.parse(String(calls[0]?.init.body)).manifest;
    expect(Object.keys(manifest)).toHaveLength(3);
    expect(manifest["/t/a/screens/home.html"].hash).toBe(manifest["/t/b/screens/home.html"].hash);
    const form = formOf(calls[1]?.init);
    expect([...form.keys()]).toEqual([svg]);
    expect(new Headers(calls[1]?.init.headers).get("authorization")).toBe("Bearer s");
    const put = calls[2];
    expect(put?.url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/acc/workers/scripts/kostprobe",
    );
    const meta = await metadataOf(put?.init);
    expect(meta).toMatchObject({
      main_module: "worker.js",
      assets: { jwt: "done" },
      bindings: [{ type: "assets", name: "ASSETS" }],
      keep_bindings: ["d1", "secret_text"],
    });
  });

  it("completes with the session token when Cloudflare has every file", async () => {
    const { calls, fetchFn } = fake((url) =>
      url.endsWith("/assets-upload-session") ? envelope({ jwt: "s", buckets: [] }) : envelope({}),
    );
    const base = "http://127.0.0.1:1/client/v4";
    expect(
      (await deployAssets(TARGET, files, "", { fetch: fetchFn, apiBase: base })).uploaded,
    ).toBe(0);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.url.startsWith(base)).toBe(true);
    const meta = await metadataOf(calls[1]?.init);
    expect(meta.assets.jwt).toBe("s");
  });

  it("accepts `errors: null`, which the assets API sends on success", async () => {
    const { fetchFn } = fake((url) =>
      Response.json({
        success: true,
        errors: null,
        messages: null,
        result: url.endsWith("/assets-upload-session") ? { jwt: "s", buckets: [] } : {},
      }),
    );
    await expect(deployAssets(TARGET, files, "", { fetch: fetchFn })).resolves.toEqual({
      uploaded: 0,
    });
  });

  it("answers E_SHARE for a rejected token, an API error and no network", async () => {
    const cases: (() => Response)[] = [
      () => envelope(null, 403),
      () => Response.json({ success: false, errors: [{ message: "boom" }] }, { status: 500 }),
      () => envelope({ unexpected: true }),
      () => {
        throw new TypeError("fetch failed");
      },
    ];
    for (const answer of cases) {
      const { fetchFn } = fake(answer);
      const e = await deployAssets(TARGET, files, "", { fetch: fetchFn }).catch((x: unknown) => x);
      expect(e).toBeInstanceOf(KpError);
      expect((e as KpError).code).toBe("E_SHARE");
    }
  });
});
