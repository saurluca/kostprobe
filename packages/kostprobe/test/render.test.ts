import { describe, expect, it } from "vitest";
import { type ReadTwin, renderScreen, scriptIssues } from "../src/daemon/render.ts";

const twin =
  (files: Record<string, string>): ReadTwin =>
  (rel) =>
    Promise.resolve(files[rel]);
const opts = { css: () => Promise.resolve(".p-4{padding:1rem}"), alpineSrc: "/_kp/alpine.js" };

const FILES = {
  "screens/settings.html": `<!doctype html>
<html><head><title>Settings</title></head>
<body class="p-4">
  <kp-block name="card" title="Account &amp; &quot;login&quot;">
    <p>Signed in as <b>{{title}}</b></p>
    <kp-block name="row" label="Log out"></kp-block>
  </kp-block>
  <template x-if="open"><kp-block name="row" label="Hidden"></kp-block></template>
  <a href="kp:screen/home">Home</a>
  <a href="kp:screen/nope">Missing</a>
  <a href="https://example.com">External</a>
</body></html>`,
  "screens/home.html": "<p>Home</p>",
  "blocks/card.html": `<section class="rounded-card" aria-label="{{title}}"><h2>{{title}}</h2><kp-slot></kp-slot></section>`,
  "blocks/row.html": `<button class="w-full" x-on:click="open = !open">{{label}}{{unknown}}</button>`,
};

describe("renderScreen", () => {
  it("expands blocks, rewrites links and injects head assets", async () => {
    const r = await renderScreen(twin(FILES), "settings", opts);
    expect(r.brokenLinks).toEqual(["nope"]);
    await expect(r.html).toMatchFileSnapshot("__golden__/render/settings.html");
  });

  it("keeps an existing charset and viewport and escapes </style in CSS", async () => {
    const files = {
      "screens/a.html":
        '<html><head><meta charset="utf-8"><meta name="viewport" content="width=390"></head><body></body></html>',
    };
    const css = () => Promise.resolve('.x::after{content:"</style><b>"}');
    const { html } = await renderScreen(twin(files), "a", { ...opts, css });
    expect(html.match(/charset/g)).toHaveLength(1);
    expect(html.match(/name="viewport"/g)).toHaveLength(1);
    expect(html).toContain('content:"<\\/style><b>"');
  });

  it.each([
    ["a <script> in the screen", { "screens/s.html": "<script>alert(1)</script>" }],
    [
      "an on*= handler in a block",
      { "screens/s.html": '<kp-block name="b"></kp-block>', "blocks/b.html": '<a onclick="x()">' },
    ],
    ["a javascript: URL", { "screens/s.html": '<a href=" javascript:alert(1)">x</a>' }],
  ])("rejects %s with E_SCRIPT", async (_, files) => {
    await expect(renderScreen(twin(files), "s", opts)).rejects.toMatchObject({ code: "E_SCRIPT" });
  });

  it("rejects a block cycle with E_SCHEMA naming the chain", async () => {
    const files = {
      "screens/s.html": '<kp-block name="a"></kp-block>',
      "blocks/a.html": '<kp-block name="b"></kp-block>',
      "blocks/b.html": '<kp-block name="a"></kp-block>',
    };
    await expect(renderScreen(twin(files), "s", opts)).rejects.toMatchObject({
      code: "E_SCHEMA",
      hint: /a → b → a/,
    });
  });

  it("rejects nesting deeper than 8 with E_SCHEMA", async () => {
    const files: Record<string, string> = { "screens/s.html": '<kp-block name="b1"></kp-block>' };
    for (let i = 1; i <= 9; i++)
      files[`blocks/b${i}.html`] = i < 9 ? `<kp-block name="b${i + 1}"></kp-block>` : "x";
    await expect(renderScreen(twin(files), "s", opts)).rejects.toMatchObject({ code: "E_SCHEMA" });
    delete files["blocks/b9.html"];
    files["blocks/b8.html"] = "deep";
    expect((await renderScreen(twin(files), "s", opts)).html).toContain("deep");
  });

  it.each([
    ["a missing block", { "screens/s.html": '<kp-block name="gone"></kp-block>' }, "E_NOT_FOUND"],
    [
      "a block without a valid name",
      { "screens/s.html": '<kp-block name="../x"></kp-block>' },
      "E_SCHEMA",
    ],
    ["a missing screen", {}, "E_NOT_FOUND"],
  ])("rejects %s", async (_, files, code) => {
    await expect(renderScreen(twin(files), "s", opts)).rejects.toMatchObject({ code });
  });

  it("rejects screen ids that aren't ids", async () => {
    await expect(renderScreen(twin({}), "../x", opts)).rejects.toMatchObject({
      code: "E_NOT_FOUND",
    });
  });
});

describe("scriptIssues", () => {
  it("allows Alpine directives", () => {
    expect(
      scriptIssues(
        '<div x-data="{o:false}" @click="o=!o" x-on:keyup="o=false" :class="o && \'a\'">',
      ),
    ).toEqual([]);
  });
});
