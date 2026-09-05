import { recordUploadDate } from "./uploadDates";
import { dataApiUrl } from "./dataRelease";
export async function loadApiData<T = any>(file: string, params: Record<string, string> = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (import.meta.env.VITE_DATA_API_KEY) {
    headers["x-data-key"] = import.meta.env.VITE_DATA_API_KEY;
  }

  const res = await fetch(await dataApiUrl(file, headers, params), { headers });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`API error ${res.status}: ${text}`);
  }

  const data = await res.json();
  recordUploadDate(params.league ? `${file}:${params.league}` : file, res);
  return data;
}
