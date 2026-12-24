const { BlobServiceClient } = require("@azure/storage-blob");
const Papa = require("papaparse");
const { releaseRequest } = require("./releases");
const { createDataCache } = require("./cache");
const { resolveHistory, readHistory } = require("./history");
const { acceptsGzip, resolveCompressed, readCompressed } = require("./compressed");

const CURRENT_SEASON = 2026;
const RECENT_SEASON_WINDOW = 3;
const MIN_RECENT_SEASON = CURRENT_SEASON - (RECENT_SEASON_WINDOW - 1);
const RESPONSE_CACHE_SECONDS = Number(process.env.DATA_RESPONSE_CACHE_SECONDS || 300);
const MEMORY_CACHE_MAX_ITEMS = Number(process.env.DATA_MEMORY_CACHE_MAX_ITEMS || 96);
const MEMORY_CACHE_MAX_BYTES = Number(process.env.DATA_MEMORY_CACHE_MAX_BYTES || 384*1024*1024);

const memoryCache = createDataCache({maxItems:MEMORY_CACHE_MAX_ITEMS,maxBytes:MEMORY_CACHE_MAX_BYTES});
let storageConnection, storageClient;

const ALLOWED_FILES = new Set([
  "roster_players.csv",
  "team_kpis.csv",
  "team_rank_timeseries.csv",
  "team_rank_timeseries_aflw.csv",
  "team_skill_radar.csv",
  "team_skill_radar_aflw.csv",
  "player_acquisition_breakdown.csv",
  "player_acquisition_breakdown_aflw.csv",
  "player_projections.csv",
  "player_projections_aflw.csv",
  "form_player_afl.csv",
  "form_player_aflw.csv",
  "form_player_vfl.csv",
  "roster_players_aflw.csv",
  "team_kpis_aflw.csv",
  "career_projections.csv",
  "career_projections_aflw.csv",
  "player_stats_wide_avg_aflw_sen_league3_level1_2019_to_2026.csv",
  "CD_player_stats_agg.csv",
  "comparable_players.csv",
  "team_dashboard_2026.json",
  "career_dashboard_2026.json",
  "league_trends.json",
  "second_tier_ratings_payload.json",
  "second_tier_ratings_payload_mens_u18.json",
  "second_tier_ratings_payload_second_tier_senior.json",
  "second_tier_ratings_payload_womens.json",
  "second_tier_ratings_payload_other.json",
  "tier2_champion_ratings_2026.json"
]);

const RECENT_SEASON_FIELDS_BY_FILE = {
  "roster_players.csv": ["season"],
  "roster_players_aflw.csv": ["season"],
  "team_kpis.csv": ["season"],
  "team_kpis_aflw.csv": ["season"],
  // rank timeseries: no server-side filter — the chart needs full history
  // (10-year window is applied client-side after load)
  "team_skill_radar.csv": ["season", "season.id"],
  "team_skill_radar_aflw.csv": ["season", "season.id"],
  "player_acquisition_breakdown.csv": ["Year"],
  "player_acquisition_breakdown_aflw.csv": ["Year"],
  "player_projections.csv": ["season"],
  "player_projections_aflw.csv": ["season"],
  "form_player_afl.csv": ["season"],
  "form_player_aflw.csv": ["season"],
  "form_player_vfl.csv": ["season"],
  "player_stats_wide_avg_aflw_sen_league3_level1_2019_to_2026.csv": ["Season"],
};

module.exports = async function (context, req) {
  try {
    const apiKey = req.headers["x-data-key"];
    const expected = process.env.DATA_API_KEY;

    if (!expected) {
      context.res = { status: 500, body: "Server misconfigured: missing DATA_API_KEY" };
      return;
    }

    if (!apiKey || apiKey !== expected) {
      context.res = { status: 401, body: "Unauthorized" };
      return;
    }

    const file = (req.query.file || "").trim();
    if (!ALLOWED_FILES.has(file) && file !== "__release__") {
      context.res = { status: 400, body: "Invalid file" };
      return;
    }

    const playerId = String(req.query.playerId || "").trim();
    const encoding = req.query.encoding;
    if(encoding!==undefined&&!['gzip','identity'].includes(encoding)){
      context.res={status:400,body:'Invalid data encoding'};return;
    }
    if (playerId && (file !== "second_tier_ratings_payload.json" || !/^[A-Za-z0-9_-]{1,80}$/.test(playerId))) {
      context.res = { status: 400, body: "Invalid player history request" };
      return;
    }

    const conn = process.env.AZURE_STORAGE_CONNECTION_STRING;
    const containerName = process.env.DATA_CONTAINER || "data";

    if (!conn) {
      context.res = { status: 500, body: "Server misconfigured: missing AZURE_STORAGE_CONNECTION_STRING" };
      return;
    }

    if(storageConnection!==conn){storageClient=BlobServiceClient.fromConnectionString(conn);storageConnection=conn;}
    const containerClient = storageClient.getContainerClient(containerName);
    const release = await releaseRequest(containerClient, req.query, process.env.DATA_RELEASES_ENABLED === "true");
    if (release.response) {
      context.res = { ...release.response, headers: { "content-type": "application/json", "cache-control": "no-store" } };
      return;
    }
    const league = String(req.query.league || "").trim().toLowerCase();
    let resolvedBlob = (playerId && await resolveHistory(containerClient, containerName, release.prefix, playerId)) ||
      await resolveBlobClient(containerClient, file, league, release.prefix);
    // Combined league fallbacks still need filtering; all normal split payloads
    // can be passed through byte-for-byte without parsing or serializing JSON.
    const needsLeagueFilter=resolvedBlob.blobName.endsWith('/league_trends.json')&&(league==='afl'||league==='aflw');
    // SWA terminates HTTP compression negotiation before the function. Browser
    // loaders explicitly request this representation through the preserved query.
    const wantsGzip=encoding==='gzip'||(encoding===undefined&&acceptsGzip(req.headers['accept-encoding']));
    if(!playerId&&file.endsWith('.json')&&!needsLeagueFilter&&wantsGzip){
      resolvedBlob=await resolveCompressed(containerClient,containerName,release.prefix,resolvedBlob)||resolvedBlob;
    }
    const blobClient = resolvedBlob.blobClient;
    const blobName = resolvedBlob.blobName;
    const props = resolvedBlob.props;
    const sourceCacheKey = [
      containerName,
      blobName,
      league,
      props.etag || "",
      props.lastModified ? props.lastModified.toISOString() : ""
    ].join("|");
    const loaded = await memoryCache.load(sourceCacheKey+(playerId?'|history-index':resolvedBlob.compressedEntry?'|gzip':'|full'),async()=>{
      if(resolvedBlob.compressedEntry){
        const body=await readCompressed(blobClient,resolvedBlob.compressedEntry);
        return {value:body,bytes:body.length};
      }
      const rawText=resolvedBlob.historyEntry ? await readHistory(blobClient,resolvedBlob.historyEntry) :
        await streamToString((await blobClient.download()).readableStreamBody);
      if(playerId){
        const payload=JSON.parse(rawText),index=new Map();let bytes=0;
        // Retain serialized slices once, not a full-source parse and a separate
        // cache entry for every player on every request. Discard unrelated data.
        for(const [id,games] of Object.entries(payload.gamesByPlayer||{})){
          const body=JSON.stringify({playerId:id,games});index.set(id,body);
          bytes+=2*Buffer.byteLength(body,'utf8')+128;
        }
        return {value:index,bytes};
      }
      let body;
      if(file.endsWith('.json'))body=filterJsonPayload(blobName.split('/').pop(),rawText,{league});
      else{
        const parsed=Papa.parse(rawText,{header:true,dynamicTyping:true,skipEmptyLines:true});
        if(parsed.errors?.length)throw new Error('CSV parse error');
        body=filterRecentRows(file,parsed.data);
      }
      // Serializing once also avoids repeated object-to-JSON work in the worker.
      if(typeof body!=='string')body=JSON.stringify(body);
      return {value:body,bytes:2*Buffer.byteLength(body,'utf8')};
    });
    const body=playerId ? loaded.value.get(playerId)||JSON.stringify({playerId,games:[]}) : loaded.value;
    context.res = buildJsonResponse(body,props,loaded.cache,blobName,Boolean(resolvedBlob.compressedEntry));
  } catch (err) {
    context.log?.error?.('Dashboard data load failed', {name:err?.name,code:err?.code,status:err?.statusCode||err?.status_code});
    const missing = err?.statusCode === 404 || err?.status_code === 404;
    context.res = {
      status: missing ? 404 : 500,
      headers: { "content-type": "application/json", "cache-control": "no-store" },
      body: { message: missing ? "Requested data is missing from the selected release" : "Unable to load dashboard data" },
    };
  }
};

async function resolveBlobClient(containerClient, file, league, prefix = "") {
  if (file === "league_trends.json" && (league === "afl" || league === "aflw")) {
    const splitName = `${prefix}league_trends_${league}.json`;
    const splitClient = containerClient.getBlobClient(splitName);
    try {
      const splitProps = await splitClient.getProperties();
      return { blobClient: splitClient, blobName: splitName, props: splitProps };
    } catch (err) {
      if (err?.statusCode && err.statusCode !== 404) throw err;
    }
  }

  const blobClient = containerClient.getBlobClient(`${prefix}${file}`);
  const props = await blobClient.getProperties();
  return { blobClient, blobName: `${prefix}${file}`, props };
}

function buildJsonResponse(body, props, cacheStatus, sourceFile, compressed=false) {
  const lastModified = props.lastModified ? props.lastModified.toUTCString() : undefined;
  return {
    status: 200,
    headers: {
      "content-type": "application/json",
      "cache-control": `private, max-age=${RESPONSE_CACHE_SECONDS}`,
      "vary": "x-data-key, accept-encoding",
      ...(compressed ? {"content-encoding":"gzip"} : {}),
      "etag": props.etag || "",
      "last-modified": lastModified || "",
      "x-file-last-modified": lastModified || "",
      "x-data-cache": cacheStatus,
      "x-data-source-file": sourceFile,
      "x-data-release": sourceFile.startsWith("releases/") ? sourceFile.split("/")[1] : "legacy"
    },
    body
  };
}

function filterJsonPayload(file, rawText, options) {
  if (file !== "league_trends.json") return rawText;

  const payload = JSON.parse(rawText);
  const league = options.league;
  if (!league || !payload?.leagues?.[league]) return payload;

  return {
    ...payload.leagues[league],
    selectedLeague: league
  };
}

function filterRecentRows(file, rows) {
  const seasonFields = RECENT_SEASON_FIELDS_BY_FILE[file];
  if (!seasonFields || !Array.isArray(rows)) return rows;

  return rows.filter((row) => {
    const season = extractSeasonValue(row, seasonFields);
    return season != null && season >= MIN_RECENT_SEASON && season <= CURRENT_SEASON;
  });
}

function extractSeasonValue(row, fields) {
  if (!row || typeof row !== "object") return null;
  for (const field of fields) {
    const raw = row[field];
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function streamToString(readable) {
  return new Promise((resolve, reject) => {
    if (!readable) return resolve("");
    const chunks = [];
    readable.on("data", (d) => chunks.push(Buffer.isBuffer(d) ? d : Buffer.from(d)));
    readable.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    readable.on("error", reject);
  });
}
