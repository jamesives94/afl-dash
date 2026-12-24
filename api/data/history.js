const {createHash}=require('node:crypto');
const {gunzip}=require('node:zlib');
const {promisify}=require('node:util');
const {createDataCache}=require('./cache');
const unzip=promisify(gunzip);
const manifests=createDataCache({maxItems:32,maxBytes:1024*1024});
const MANIFEST='player_history_manifest.json';
const SHARDS=64;
const shardName=id=>`player_history_${String(createHash('sha256').update(id).digest()[0]%SHARDS).padStart(2,'0')}.json.gz`;

async function readBuffer(client){
  const {readableStreamBody}=await client.download();
  const chunks=[];
  for await(const chunk of readableStreamBody)chunks.push(Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function resolveHistory(container,containerName,prefix,playerId){
  if(!prefix)return null;
  const loaded=await manifests.load(`${containerName}|${prefix}`,async()=>{
    const client=container.getBlobClient(prefix+MANIFEST);
    let raw;
    try{raw=await readBuffer(client);}catch(err){
      if(err?.statusCode===404||err?.status_code===404)return {value:null,bytes:1};
      throw err;
    }
    const value=JSON.parse(raw.toString('utf8'));
    if(value.version!==1||value.shards!==SHARDS||value.encoding!=='gzip'||
      value.source?.file!=='second_tier_ratings_payload.json'||!/^[a-f0-9]{64}$/.test(value.source.sha256)||
      Object.keys(value.files||{}).length!==SHARDS)throw new Error('Invalid player history manifest');
    for(let i=0;i<SHARDS;i++){
      const entry=value.files[`player_history_${String(i).padStart(2,'0')}.json.gz`];
      if(!entry||!/^[a-f0-9]{64}$/.test(entry.sha256)||!Number.isInteger(entry.size)||entry.size<1)
        throw new Error('Incomplete player history manifest');
    }
    return {value,bytes:raw.length*2};
  });
  if(!loaded.value)return null; // Older releases retain their own complete source.
  const name=shardName(playerId),blobName=prefix+name;
  const blobClient=container.getBlobClient(blobName),props=await blobClient.getProperties();
  return {blobClient,blobName,props,historyEntry:loaded.value.files[name]};
}

async function readHistory(client,entry){
  const raw=await readBuffer(client);
  if(raw.length!==entry.size||createHash('sha256').update(raw).digest('hex')!==entry.sha256)
    throw new Error('Player history shard content mismatch');
  return (await unzip(raw)).toString('utf8');
}

module.exports={resolveHistory,readHistory,shardName,readBuffer};
