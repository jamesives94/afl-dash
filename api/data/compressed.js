const {createHash}=require('node:crypto');
const {createDataCache}=require('./cache');
const {readBuffer}=require('./history');
const manifests=createDataCache({maxItems:32,maxBytes:1024*1024});

function acceptsGzip(header=''){
  const options=String(header).toLowerCase().split(',').map(item=>{
    const [name,...params]=item.trim().split(';');
    const q=params.map(s=>s.trim()).find(s=>s.startsWith('q='));
    return {name:name.trim(),q:q?Number(q.slice(2)):1};
  });
  const selected=options.find(o=>o.name==='gzip')||options.find(o=>o.name==='*');
  return Boolean(selected&&selected.q>0&&selected.q<=1);
}

async function resolveCompressed(container,containerName,prefix,source){
  if(!prefix)return null;
  const loaded=await manifests.load(`${containerName}|${prefix}`,async()=>{
    let raw;
    try{raw=await readBuffer(container.getBlobClient(prefix+'dashboard_compression_manifest.json'));}
    catch(err){if(err?.statusCode===404||err?.status_code===404)return {value:null,bytes:1};throw err;}
    const value=JSON.parse(raw.toString('utf8'));
    if(value.version!==1||value.encoding!=='gzip'||!value.files||Object.keys(value.files).length>100)
      throw new Error('Invalid dashboard compression manifest');
    for(const [name,entry] of Object.entries(value.files)){
      if(!/^[A-Za-z0-9_.-]+\.json$/.test(name)||entry.file!==name+'.gz'||
        !/^[a-f0-9]{64}$/.test(entry.sha256)||!/^[a-f0-9]{64}$/.test(entry.source_sha256)||
        !Number.isInteger(entry.size)||entry.size<1||!Number.isInteger(entry.source_size)||entry.source_size<1)
        throw new Error('Invalid compressed dashboard entry');
    }
    return {value,bytes:raw.length*2};
  });
  if(!loaded.value)return null;
  const name=source.blobName.slice(prefix.length),entry=loaded.value.files[name];
  if(!entry)throw new Error('Compressed dashboard missing from selected release');
  const blobName=prefix+entry.file,blobClient=container.getBlobClient(blobName);
  return {blobName,blobClient,props:await blobClient.getProperties(),compressedEntry:entry};
}

async function readCompressed(client,entry){
  const raw=await readBuffer(client);
  if(raw.length!==entry.size||createHash('sha256').update(raw).digest('hex')!==entry.sha256)
    throw new Error('Compressed dashboard content mismatch');
  return raw;
}

module.exports={acceptsGzip,resolveCompressed,readCompressed};
