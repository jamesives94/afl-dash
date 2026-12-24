// Read-only deployed checks. Credentials are provided through the environment.
// Usage: STAGING_BASE_URL=... DATA_API_KEY=... node ... <bundle> <release> <report> [fault-release]
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const [bundle, release, reportPath, faultRelease] = process.argv.slice(2);
const base = process.env.STAGING_BASE_URL, key = process.env.DATA_API_KEY;
assert.ok(base && key && bundle && reportPath && /^[a-f0-9]{64}$/.test(release));
const checks = [];
async function request(file, params = {}, credential = key) {
  const response = await fetch(`${base}/api/data?${new URLSearchParams({file,encoding:'gzip',...params})}`, {
    headers: credential ? {'x-data-key':credential} : {}, signal: AbortSignal.timeout(120000),
  });
  const body = await response.text();
  let json; try {json = JSON.parse(body);} catch {json = null;}
  return {response, body, json};
}
async function check(name, work) {
  const started=Date.now(); await work(); checks.push({name,pass:true,milliseconds:Date.now()-started});
  console.log(`PASS: ${name}`);
}
function sameRelease(result) {
  assert.equal(result.response.status,200);
  assert.equal(result.response.headers.get('x-data-release'),release);
  assert.ok(result.response.headers.get('x-data-source-file').startsWith(`releases/${release}/`));
}
function local(name) {return JSON.parse(fs.readFileSync(path.join(bundle,name),'utf8'));}
(async () => {
  await check('Missing and incorrect API keys are rejected',async()=>{
    for(const credential of ['', 'incorrect-staging-key']) {
      assert.equal((await request('__release__',{},credential)).response.status,401);
    }
  });
  await check('Active release matches the validated candidate',async()=>{
    const result=await request('__release__');assert.equal(result.response.status,200);
    assert.equal(result.json.release,release);
    assert.equal(result.response.headers.get('cache-control'),'no-store');
  });
  await check('Unpinned and malformed requests fail closed',async()=>{
    assert.equal((await request('career_dashboard_2026.json')).response.status,409);
    assert.equal((await request('career_dashboard_2026.json',{release:'../old'})).response.status,400);
  });
  await check('Deployed career payload matches the exact complete candidate',async()=>{
    const result=await request('career_dashboard_2026.json',{release});sameRelease(result);
    assert.deepEqual(result.json,local('career_dashboard_2026.json'));
  });
  await check('League-specific requests use the same release',async()=>{
    for(const league of ['afl','aflw']) {
      const result=await request('league_trends.json',{release,league});sameRelease(result);
      assert.deepEqual(result.json,local(`league_trends_${league}.json`));
    }
  });
  await check('Player histories match their source and remain isolated across cache hits',async()=>{
    const data=local('second_tier_ratings_payload.json');
    const ids=Object.keys(data.gamesByPlayer).filter(id=>data.gamesByPlayer[id]?.length).slice(0,2);
    assert.equal(ids.length,2);
    for(const playerId of [...ids,ids[0]]) {
      const result=await request('second_tier_ratings_payload.json',{release,playerId});sameRelease(result);
      assert.deepEqual(result.json,{playerId,games:data.gamesByPlayer[playerId]});
      if(fs.existsSync(path.join(bundle,'player_history_manifest.json'))){
        const shard=require('../api/data/history').shardName(playerId);
        assert.equal(result.response.headers.get('x-data-source-file'),`releases/${release}/${shard}`);
      }
    }
  });
  if(faultRelease) {
    await check('An intentionally absent release file never falls back to root data',async()=>{
      const result=await request('career_dashboard_2026.json',{release:faultRelease});
      assert.equal(result.response.status,404);
      assert.match(result.json.message,/selected release/);
      assert.equal(result.response.headers.get('cache-control'),'no-store');
    });
    await check('Combined league fallback stays within the requested release',async()=>{
      const result=await request('league_trends.json',{release:faultRelease,league:'aflw'});
      assert.equal(result.response.status,200);
      assert.equal(result.response.headers.get('x-data-release'),faultRelease);
      assert.deepEqual(result.json,{marker:'staging-aflw',selectedLeague:'aflw'});
    });
  }
  const hash=crypto.createHash('sha256').update(fs.readFileSync(path.join(bundle,'career_dashboard_2026.json'))).digest('hex');
  fs.writeFileSync(reportPath,JSON.stringify({pass:true,url:base,release,career_payload_sha256:hash,checks},null,2)+'\n');
})().catch(error=>{
  fs.writeFileSync(reportPath,JSON.stringify({pass:false,url:base,release,checks,error:error.message},null,2)+'\n');
  console.error(error.message);process.exitCode=1;
});
