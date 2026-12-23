const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { Readable } = require('node:stream');
const { releaseRequest } = require('./releases.js');

function handler(files) {
  const requested = [];
  const container = { getBlobClient(name) {
    requested.push(name);
    return {
      async getProperties() {
        if (!(name in files)) throw { statusCode: 404 };
        return { etag: name, lastModified: new Date('2026-12-23T00:00:00Z') };
      },
      async download() { return { readableStreamBody: Readable.from([JSON.stringify(files[name])]) }; },
    };
  } };
  const module = { exports: {} };
  vm.runInNewContext(fs.readFileSync('api/data/index.js','utf8'), {
    module, Buffer, Date, Map, global: {},
    process: { env: { DATA_API_KEY: 'test-key', AZURE_STORAGE_CONNECTION_STRING: 'test', DATA_RELEASES_ENABLED: 'true' } },
    require(name) {
      if (name === '@azure/storage-blob') return { BlobServiceClient: {
        fromConnectionString() { return { getContainerClient() { return container; } }; },
      } };
      if (name === 'papaparse') return {};
      if (name === './releases') return { releaseRequest };
      throw new Error(name);
    },
  });
  return { run: module.exports, requested };
}

test('pinned player-history requests preserve ID slicing and cache isolation', async () => {
  const release='a'.repeat(64), name=`releases/${release}/second_tier_ratings_payload.json`;
  const h=handler({[name]:{gamesByPlayer:{one:[{rating:7}],two:[{rating:9}]}}});
  for (const playerId of ['one','two','one']) {
    const context={};
    await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'second_tier_ratings_payload.json',release,playerId}});
    assert.equal(context.res.status,200);
    assert.equal(context.res.body.playerId,playerId);
    assert.equal(context.res.body.games[0].rating,playerId==='one'?7:9);
    assert.equal(context.res.headers['x-data-release'],release);
  }
  assert.ok(h.requested.every(value=>value===name));
});

test('league fallback stays in the selected release and filters the combined JSON', async () => {
  const release='b'.repeat(64), name=`releases/${release}/league_trends.json`;
  const h=handler({[name]:{leagues:{afl:{value:1},aflw:{value:2}}}}), context={};
  await h.run(context,{headers:{'x-data-key':'test-key'},query:{file:'league_trends.json',release,league:'aflw'}});
  assert.equal(context.res.status,200);
  assert.equal(context.res.body.value,2);
  assert.equal(context.res.body.selectedLeague,'aflw');
  assert.ok(h.requested.every(value=>value.startsWith(`releases/${release}/`)));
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
