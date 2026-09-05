const RELEASE_ID = /^[a-f0-9]{64}$/;

async function releaseRequest(container, query, enabled) {
  if (query.file === "__release__") {
    if (!enabled) return { response: { status: 200, body: { release: null } } };
    const download = await container.getBlobClient("current-release.json").downloadToBuffer();
    const pointer = JSON.parse(download.toString("utf8"));
    if (pointer.version !== 1 || !RELEASE_ID.test(pointer.release)) {
      throw new Error("Invalid dashboard release pointer");
    }
    return { response: { status: 200, body: { release: pointer.release } } };
  }
  const release = query.release;
  if (release !== undefined && !RELEASE_ID.test(release)) {
    return { response: { status: 400, body: "Invalid release" } };
  }
  if (enabled && !release) {
    return { response: { status: 409, body: "Reload the dashboard to select a data release" } };
  }
  return { prefix: release ? `releases/${release}/` : "" };
}

module.exports = { releaseRequest };
