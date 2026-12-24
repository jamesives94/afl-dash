const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { releaseRequest } = require('./releases.js');
const {createHash}=require('node:crypto');
const {gzipSync,gunzipSync}=require('node:zlib');

function shardedFiles(release,playerId,games){
  const {shardName}=require('./history');
  const name=shardName(playerId),raw=gzipSync(JSON.stringify({gamesByPlayer:{[playerId]:games}}));
  const entry={size:raw.length,sha256:createHash('sha256').update(raw).digest('hex')};
  const manifest={version:1,shards:64,encoding:'gzip',source:{file:'second_tier_ratings_payload.json',sha256:'0'.repeat(64)},
    files:Object.fromEntries(Array.from({length:64},(_,i)=>[`player_history_${String(i).padStart(2,'0')}.json.gz`,entry]))};
  return {[`releases/${release}/player_history_manifest.json`]:manifest,[`releases/${release}/${name}`]:raw};
}

function handler(files) {
  const requested = [];
  const downloaded = [];
  const container = { getBlobClient(name) {
    requested.push(name);
    return {
      async getProperties() {
        if (!(name in files)) throw { statusCode: 404 };
        return { etag: name, lastModified: new Date('2026-12-23T00:00:00Z') };
      },
      async download() {
        if (!(name in files)) throw { statusCode: 404 };
        downloaded.push(name);
        return { readableStreamBody: Readable.from([Buffer.isBuffer(files[name])?files[name]:JSON.stringify(files[name])]) };
      },
    };
  } };
  const module = { exports: {} };
  // A separate function worker has separate module caches.
  delete require.cache[require.resolve('./history')];
  const history=require('./history');
  delete require.cache[require.resolve('./compressed')];
  const compressed=require('./compressed');
  vm.runInNewContext(fs.readFileSync('api/data/index.js','utf8'), {
    module, Buffer, Date, Map, global: {},
    process: { env: { DATA_API_KEY: 'test-key', AZURE_STORAGE_CONNECTION_STRING: 'test', DATA_RELEASES_ENABLED: 'true' } },
    require(name) {
      if (name === '@azure/storage-blob') return { BlobServiceClient: {
        fromConnectionString() { return { getContainerClient() { return container; } }; },
      } };
      if (name === 'papaparse') return {};
      if (name === './releases') return { releaseRequest };
      if (name === './cache') return require('./cache');
      if (name === './history') return history;
      if (name === './compressed') return compressed;
      throw new Error(name);
    },
  });
  return { run: module.exports, requested, downloaded };
}

test('simultaneous requests share one storage read and preserve different player slices',async()=>{
  const release='d'.repeat(64),name=`releases/${release}/second_tier_ratings_payload.json`;
  const gamesByPlayer=Object.fromEntries(Array.from({length:30},(_,i)=>[String(i),[{rating:i}]]));
  const h=handler({[name]:{gamesByPlayer}});
  await Promise.all(Array.from({length:30},async(_,i)=>{
    const context={};await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'second_tier_ratings_payload.json',release,playerId:String(i)}});
    assert.equal(context.res.status,200);
    const body=typeof context.res.body==='string'?JSON.parse(context.res.body):context.res.body;
    assert.equal(body.playerId,String(i));assert.equal(body.games[0].rating,i);
  }));
  assert.equal(h.downloaded.length,1);
  const context={};await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'second_tier_ratings_payload.json',release,playerId:'0'}});
  assert.equal(h.downloaded.length,1,'Browsing many players must not evict the shared source');
});

test('pinned player-history requests preserve ID slicing and cache isolation', async () => {
  const release='a'.repeat(64), name=`releases/${release}/second_tier_ratings_payload.json`;
  const h=handler({[name]:{gamesByPlayer:{one:[{rating:7}],two:[{rating:9}]}}});
  for (const playerId of ['one','two','one']) {
    const context={};
    await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'second_tier_ratings_payload.json',release,playerId}});
    assert.equal(context.res.status,200);
    const body=JSON.parse(context.res.body);
    assert.equal(body.playerId,playerId);
    assert.equal(body.games[0].rating,playerId==='one'?7:9);
    assert.equal(context.res.headers['x-data-release'],release);
  }
  assert.ok(h.requested.every(value=>value.startsWith(`releases/${release}/`)));
});

test('league fallback stays in the selected release and filters the combined JSON', async () => {
  const release='b'.repeat(64), name=`releases/${release}/league_trends.json`;
  const h=handler({[name]:{leagues:{afl:{value:1},aflw:{value:2}}}}), context={};
  await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'league_trends.json',release,league:'aflw'}});
  assert.equal(context.res.status,200);
  const body=JSON.parse(context.res.body);
  assert.equal(body.value,2);
  assert.equal(body.selectedLeague,'aflw');
  assert.ok(h.requested.every(value=>value.startsWith(`releases/${release}/`)));
});

test('history indexes cannot replace the full payload or cross release boundaries',async()=>{
  const a='1'.repeat(64),b='2'.repeat(64),file='second_tier_ratings_payload.json';
  const h=handler({[`releases/${a}/${file}`]:{marker:'old',gamesByPlayer:{one:[1]}},
    [`releases/${b}/${file}`]:{marker:'new',gamesByPlayer:{one:[2]}}});
  for(const [release,playerId,expected] of [[a,'one',1],[b,'one',2],[a,'one',1]]){
    const context={};await h.run(context,{headers:{'x-data-key':'test-key'},query:{file,release,playerId}});
    assert.equal(JSON.parse(context.res.body).games[0],expected);
  }
  const full={};await h.run(full,{headers:{'x-data-key':'test-key'},query:{file,release:a}});
  assert.equal(JSON.parse(full.res.body).marker,'old');
  const absent={};await h.run(absent,{headers:{'x-data-key':'test-key'},query:{file,release:a,playerId:'__proto__'}});
  assert.deepEqual(JSON.parse(absent.res.body),{playerId:'__proto__',games:[]});
});

test('a missing release file returns a clear error without root fallback or a stack trace', async () => {
  const release='c'.repeat(64), h=handler({'career_dashboard_2026.json':{stale:true}}), context={};
  await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'career_dashboard_2026.json',release}});
  assert.equal(context.res.status,404);
  assert.match(context.res.body.message,/selected release/);
  assert.equal(context.res.headers['cache-control'],'no-store');
  assert.deepEqual(h.requested,[`releases/${release}/career_dashboard_2026.json`]);
});

test('missing or incorrect API credentials cannot read a release', async () => {
  const h=handler({});
  for(const headers of [{},{'x-data-key':'wrong'}]) {
    const context={};
    await h.run(context,{headers,query:{file:'__release__'}});
    assert.equal(context.res.status,401);
  }
  assert.equal(h.requested.length,0);
});

test('compressed histories preserve exact slices without downloading the full source',async()=>{
  const a='e'.repeat(64),b='f'.repeat(64),playerId='123';
  const h=handler({...shardedFiles(a,playerId,[{rating:7.25,missing:null}]),...shardedFiles(b,playerId,[{rating:8}])});
  for(const [release,rating] of [[a,7.25],[b,8],[a,7.25]]){
    const context={};await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'second_tier_ratings_payload.json',release,playerId}});
    assert.equal(context.res.status,200);assert.equal(JSON.parse(context.res.body).games[0].rating,rating);
    assert.equal(context.res.headers['x-data-release'],release);
    assert.match(context.res.headers['x-data-source-file'],/player_history_\d\d.json.gz$/);
  }
  assert.equal(h.downloaded.length,4,'One manifest and one shard per release');
  assert.ok(h.requested.every(name=>!name.endsWith('second_tier_ratings_payload.json')));
});

test('missing or corrupt declared shard never falls back to a complete source',async()=>{
  for(const corrupt of [false,true]){
    const release=(corrupt?'3':'4').repeat(64),files=shardedFiles(release,'123',[1]);
    const shard=Object.keys(files).find(name=>name.endsWith('.gz'));
    if(corrupt)files[shard]=Buffer.from('bad gzip');else delete files[shard];
    files[`releases/${release}/second_tier_ratings_payload.json`]={gamesByPlayer:{'123':['wrong fallback']}};
    const h=handler(files),context={};
    await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'second_tier_ratings_payload.json',release,playerId:'123'}});
    assert.equal(context.res.status,corrupt?500:404);
    assert.ok(h.requested.every(name=>!name.endsWith('second_tier_ratings_payload.json')));
  }
});

test('precompressed JSON returns exact gzip bytes, respects negotiation and shares concurrent reads',async()=>{
  const release='5'.repeat(64),file='career_dashboard_2026.json',prefix=`releases/${release}/`;
  const raw=Buffer.from('{ "rating": 7.0000, "missing": null }\n'),zipped=gzipSync(raw);
  const manifest={version:1,encoding:'gzip',files:{[file]:{file:file+'.gz',size:zipped.length,
    sha256:createHash('sha256').update(zipped).digest('hex'),source_size:raw.length,
    source_sha256:createHash('sha256').update(raw).digest('hex')}}};
  const h=handler({[prefix+file]:raw,[prefix+file+'.gz']:zipped,[prefix+'dashboard_compression_manifest.json']:manifest});
  await Promise.all(Array.from({length:25},async()=>{
    const context={};await h.run(context,{headers:{'x-data-key':'test-key','accept-encoding':'gzip, br'},query:{file,release}});
    assert.equal(context.res.status,200);assert.equal(context.res.headers['content-encoding'],'gzip');
    assert.deepEqual(gunzipSync(context.res.body),raw);assert.deepEqual(context.res.body,zipped);
  }));
  assert.equal(h.downloaded.length,2,'Only the manifest and compressed representation are downloaded');
  const plain={};await h.run(plain,{headers:{'x-data-key':'test-key','accept-encoding':'gzip;q=0, identity'},query:{file,release}});
  assert.equal(plain.res.status,200);assert.equal(plain.res.headers['content-encoding'],undefined);
  assert.equal(plain.res.body,raw.toString());assert.match(plain.res.headers.vary,/accept-encoding/);
});

test('gzip negotiation honours explicit refusal and wildcard weights',()=>{
  const {acceptsGzip}=require('./compressed');
  for(const header of ['gzip','br, GZIP;q=0.5','*;q=1'])assert.equal(acceptsGzip(header),true);
  for(const header of ['', 'br','gzip;q=0,*;q=1','gzip;q=bad','gzip;q=2'])assert.equal(acceptsGzip(header),false);
});

test('a declared missing compressed response fails without raw or root fallback',async()=>{
  const release='6'.repeat(64),file='career_dashboard_2026.json',prefix=`releases/${release}/`;
  const h=handler({[prefix+file]:{rating:7},[prefix+'dashboard_compression_manifest.json']:{version:1,encoding:'gzip',
    files:{[file]:{file:file+'.gz',size:20,sha256:'0'.repeat(64),source_size:12,source_sha256:'1'.repeat(64)}}}}),context={};
  await h.run(context,{headers:{'x-data-key':'test-key','accept-encoding':'gzip'},query:{file,release}});
  assert.equal(context.res.status,404);assert.deepEqual(h.downloaded,[prefix+'dashboard_compression_manifest.json']);
});
