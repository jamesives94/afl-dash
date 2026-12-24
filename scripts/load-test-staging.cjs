// Bounded read-only load test for the isolated career staging environment.
// DATA_API_KEY stays in the environment. Never target the production hostname.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { performance } = require('node:perf_hooks');
const config = JSON.parse(fs.readFileSync(process.argv[2] || 'config/staging-load-test.json'));
const reportPath = process.argv[3] || 'staging-load-results.json';
const profile = process.argv[4] || 'full';
const key = process.env.DATA_API_KEY;
const allowedHost = 'gray-bush-05700bb10-careerstage.centralus.4.azurestaticapps.net';
if (!key || new URL(config.base_url).hostname !== allowedHost || !/^[a-f0-9]{64}$/.test(config.release)) {
  throw new Error('A staging credential, exact isolated host and expected release are required');
}
if (!['baseline','full'].includes(profile)) throw new Error('Unknown load profile');
const phases = profile === 'baseline' ? [{name:'baseline',users:1,cycles:1,initial_p95_ms:10000,interaction_p95_ms:2000}]
  : [{name:'baseline',users:1,cycles:1,initial_p95_ms:10000,interaction_p95_ms:2000},
     {name:'normal',users:10,cycles:2,initial_p95_ms:10000,interaction_p95_ms:2000},
     {name:'sustained',users:10,cycles:1,seconds:300,initial_p95_ms:10000,interaction_p95_ms:2000},
     {name:'burst',users:25,cycles:1,initial_p95_ms:15000,interaction_p95_ms:5000},
     {name:'recovery',users:1,cycles:2,initial_p95_ms:10000,interaction_p95_ms:2000}];
const started = new Date().toISOString(), start = performance.now();
const requests = [], journeys = [], results = [], active = new Set();
let stop = false, bytes = 0, maxRss = process.memoryUsage().rss, unexpected = 0;
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
const percentile = (xs,p) => xs.length ? [...xs].sort((a,b)=>a-b)[Math.ceil(p*xs.length)-1] : null;
const stats = xs => ({n:xs.length,p50_ms:percentile(xs,.5),p95_ms:percentile(xs,.95),max_ms:xs.length?Math.max(...xs):null});
async function request(phase,user,cycle,file,params={}) {
  if (stop || requests.length>=2000 || performance.now()-start>600000) throw new Error('Load safety limit reached');
  const controller = new AbortController(); active.add(controller);
  const timer = setTimeout(()=>controller.abort(),60000), t=performance.now();
  const record={phase,user,cycle,file,...params,ok:false};
  try {
    const q = new URLSearchParams({file,...(file==='__release__'?{}:{release:config.release}),
      ...(config.bulk_compression&&file!=='__release__'?{encoding:'gzip'}:{}),...params});
    const r = await fetch(config.base_url+'/api/data?'+q,{headers:{'x-data-key':key},signal:controller.signal});
    record.status=r.status;record.headers_ms=performance.now()-t;record.cache=r.headers.get('x-data-cache');
    record.source_file=r.headers.get('x-data-source-file');
    record.content_encoding=r.headers.get('content-encoding');record.content_length=r.headers.get('content-length');
    if(r.status!==200)throw new Error('Unexpected HTTP '+r.status);
    if(file!=='__release__' && r.headers.get('x-data-release')!==config.release)throw new Error('Mixed data release');
    if(file!=='__release__' && !r.headers.get('x-data-source-file')?.startsWith('releases/'+config.release+'/'))throw new Error('Unpinned source');
    if(params.playerId && config.history_shards && !/\/player_history_\d\d\.json\.gz$/.test(record.source_file||''))throw new Error('Unexpected history source');
    if(file.endsWith('.json')&&!params.playerId&&config.bulk_compression&&!/\.json\.gz$/.test(record.source_file||''))throw new Error('Unexpected bulk source');
    const hash=crypto.createHash('sha256'), small=[];let size=0;
    for await(const chunk of r.body){
      if(record.first_byte_ms===undefined)record.first_byte_ms=performance.now()-t;
      size+=chunk.length;bytes+=chunk.length;hash.update(chunk);
      if(file==='__release__' || params.playerId)small.push(Buffer.from(chunk));
      if(bytes>6*1024**3)throw new Error('Six GiB decoded-data safety limit reached');
    }
    record.bytes=size;record.sha256=hash.digest('hex');
    const expected=params.playerId?config.player_sha256?.[params.playerId]:config.sha256[file+(params.league?':'+params.league:'')];
    if(expected && record.sha256!==expected)throw new Error('Payload digest mismatch');
    if(small.length){
      const body=JSON.parse(Buffer.concat(small).toString());
      if(file==='__release__' && body.release!==config.release)throw new Error('Active pointer changed');
      if(params.playerId && (String(body.playerId)!==params.playerId || !Array.isArray(body.games)))throw new Error('Incorrect player slice');
    }
    record.ok=true;
  } catch(e) {
    record.error=e.name==='AbortError'?'Request timed out or aborted':String(e.message);
    unexpected++;
    if(unexpected>=5 || /safety limit|digest mismatch|Mixed|Unpinned|pointer changed|Incorrect|Unexpected (history|bulk) source/.test(record.error)){
      stop=true;for(const c of active)c.abort();
    }
  } finally {
    clearTimeout(timer);active.delete(controller);record.elapsed_ms=performance.now()-t;
    maxRss=Math.max(maxRss,process.memoryUsage().rss);requests.push(record);
  }
  if(!record.ok)throw new Error(record.error);
}
async function userJourney(phase,user){
  for(let cycle=0;cycle<phase.cycles&&!stop;cycle++){
    const t=performance.now();
    const journey=config.journeys?.[(user+cycle*phase.users)%config.journeys.length] ||
      {name:'career',files:['team_dashboard_2026.json','career_dashboard_2026.json']};
    try{
      await request(phase.name,user,cycle,'__release__');
      await Promise.all(journey.files.map(file=>request(phase.name,user,cycle,file)));
      journeys.push({phase:phase.name,user,cycle,journey:journey.name,initial_ms:performance.now()-t,ok:true});
      await pause(1500);
      await request(phase.name,user,cycle,'league_trends.json',{league:user%2?'aflw':'afl'});
      for(let i=0;i<2;i++){
        await pause(1000);
        await request(phase.name,user,cycle,'second_tier_ratings_payload.json',{playerId:config.player_ids[(user*2+i+cycle*phase.users*2)%config.player_ids.length]});
      }
      await pause(1500);
    }catch(e){journeys.push({phase:phase.name,user,cycle,journey:journey.name,ok:false,error:e.message});return;}
  }
  if(phase.seconds){
    const end=performance.now()+phase.seconds*1000;let browse=0;
    while(!stop&&performance.now()<end){
      await pause(5000);if(stop)break;
      try{await request(phase.name,user,'browse-'+browse,'second_tier_ratings_payload.json',
        {playerId:config.player_ids[(user+phase.users*browse++)%config.player_ids.length]});}
      catch(e){journeys.push({phase:phase.name,user,ok:false,error:e.message});break;}
    }
  }
}
function save(){
  const report={pass:results.length===phases.length&&results.every(r=>r.pass)&&!stop,started,completed:new Date().toISOString(),
    base_url:config.base_url,release:config.release,profile,config,client:{node:process.version,platform:process.platform,
      ci:Boolean(process.env.CI),runner:process.env.RUNNER_NAME||'local',region:process.env.LOAD_CLIENT_REGION||'not measured',max_rss_bytes:maxRss},
    duration_seconds:(performance.now()-start)/1000,decoded_bytes:bytes,safety_stop:stop,phases:results,requests,journeys};
  fs.mkdirSync(path.dirname(path.resolve(reportPath)),{recursive:true});fs.writeFileSync(reportPath,JSON.stringify(report,null,2)+'\n');
  return report;
}
(async()=>{
  for(const phase of phases){
    console.log('Starting '+phase.name+': '+phase.users+' simultaneous users, '+phase.cycles+' page loads each');
    await Promise.allSettled(Array.from({length:phase.users},(_,i)=>userJourney(phase,i)));
    const rs=requests.filter(r=>r.phase===phase.name),js=journeys.filter(j=>j.phase===phase.name&&j.ok);
    const initial=stats(js.map(j=>j.initial_ms));
    const interaction=stats(rs.filter(r=>r.ok&&(r.playerId||r.file==='__release__')).map(r=>r.elapsed_ms));
    const errors=rs.filter(r=>!r.ok).length;
    const result={...phase,requests:rs.length,unique_players:new Set(rs.filter(r=>r.playerId).map(r=>r.playerId)).size,
      errors,error_rate:rs.length?errors/rs.length:1,initial,interaction,
      bulk:stats(rs.filter(r=>r.ok&&!r.playerId&&r.file!=='__release__').map(r=>r.elapsed_ms)),
      initial_by_journey:Object.fromEntries([...new Set(js.map(j=>j.journey))].map(name=>
        [name,stats(js.filter(j=>j.journey===name).map(j=>j.initial_ms))])),
      cache_hits:rs.filter(r=>r.cache==='HIT').length,cache_misses:rs.filter(r=>r.cache==='MISS').length,
      shared_loads:rs.filter(r=>r.cache==='COALESCED').length};
    result.pass=js.length===phase.users*phase.cycles && result.error_rate<.01 && initial.p95_ms<=phase.initial_p95_ms && interaction.p95_ms<=phase.interaction_p95_ms && !stop;
    results.push(result);save();console.log(JSON.stringify(result));
    if(stop)break;await pause(3000);
  }
  if(!save().pass)process.exitCode=1;
})().catch(e=>{stop=true;save();console.error(e.message);process.exitCode=1;});
