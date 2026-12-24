// One shared promise pins every data loader to the same release for this page load.
let selectedRelease: Promise<string | null> | undefined;

export async function dataApiUrl(
  file: string,
  headers: Record<string, string>,
  params: Record<string, string> = {},
): Promise<string> {
  if (!selectedRelease) {
    selectedRelease = fetch("/api/data?file=__release__", { headers, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Unable to select dashboard release (${response.status})`);
        const payload = await response.json();
        if (payload.release === null) return null;
        if (typeof payload.release !== "string" || !/^[a-f0-9]{64}$/.test(payload.release)) {
          throw new Error("Invalid dashboard release identifier");
        }
        return payload.release;
      });
  }
  const release = await selectedRelease;
  const search = new URLSearchParams({ ...params, file });
  // The SWA proxy handles Accept-Encoding itself; keep the requested response
  // representation explicit so Functions can return the verified gzip buffer.
  search.set("encoding", "gzip");
  search.delete("release");
  if (release) search.set("release", release);
  return `/api/data?${search.toString()}`;
}
