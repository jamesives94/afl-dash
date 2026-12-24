const test = require("node:test");
const assert = require("node:assert/strict");
const { releaseRequest } = require("./releases.js");

const id = "a".repeat(64);
const container = {
  getBlobClient(name) {
    assert.equal(name, "current-release.json");
    return { downloadToBuffer: async () => Buffer.from(JSON.stringify({ version: 1, release: id })) };
  },
};

test("legacy mode stays on existing root files", async () => {
  assert.deepEqual(await releaseRequest(container, { file: "__release__" }, false),
    { response: { status: 200, body: { release: null } } });
  assert.deepEqual(await releaseRequest(container, { file: "roster_players.csv" }, false), { prefix: "" });
});

test("release pointer is returned once and explicit older releases remain readable", async () => {
  assert.equal((await releaseRequest(container, { file: "__release__" }, true)).response.body.release, id);
  const older = "b".repeat(64);
  assert.deepEqual(await releaseRequest(container, { file: "roster_players.csv", release: older }, true),
    { prefix: `releases/${older}/` });
});

test("unpinned or malformed release requests never fall back to root", async () => {
  assert.equal((await releaseRequest(container, { file: "roster_players.csv" }, true)).response.status, 409);
  assert.equal((await releaseRequest(container, { file: "roster_players.csv", release: "../data" }, true)).response.status, 400);
});
