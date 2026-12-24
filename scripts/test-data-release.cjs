const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const ts = require("typescript");

test("concurrent loaders share one release and cannot switch during a refresh", async () => {
  let count = 0;
  let active = "a".repeat(64);
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync("src/lib/dataRelease.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(source, { exports, URLSearchParams, fetch: async (url) => {
    assert.equal(url, "/api/data?file=__release__");
    count += 1;
    return { ok: true, json: async () => ({ release: active }) };
  } });
  const urls = await Promise.all([
    exports.dataApiUrl("roster_players.csv", {}),
    exports.dataApiUrl("career_projections.csv", {}),
  ]);
  active = "b".repeat(64);
  urls.push(await exports.dataApiUrl("league_trends.json", {}, { league: "afl", release: active }));
  assert.equal(count, 1);
  for (const url of urls) {
    const params=new URL(url, "https://example.test").searchParams;
    assert.equal(params.get("release"), "a".repeat(64));
    assert.equal(params.get("encoding"), "gzip");
  }
});
