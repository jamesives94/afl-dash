// Share concurrent loads and bound retained memory by both bytes and entries.
function createDataCache({maxItems=24,maxBytes=384*1024*1024}={}) {
  if(!Number.isInteger(maxItems)||maxItems<1||!Number.isFinite(maxBytes)||maxBytes<1)throw new Error('Invalid cache limits');
  const entries=new Map(), pending=new Map();let bytes=0;
  return {
    async load(key,loader) {
      if(entries.has(key)) {
        const entry=entries.get(key);entries.delete(key);entries.set(key,entry);
        return {value:entry.value,cache:'HIT'};
      }
      if(pending.has(key))return {value:await pending.get(key),cache:'COALESCED'};
      const promise=Promise.resolve().then(loader).then(entry=>{
        if(!Number.isFinite(entry.bytes)||entry.bytes<0)throw new Error('Invalid cache size');
        if(entry.bytes<=maxBytes){
          while(entries.size&&(entries.size>=maxItems||bytes+entry.bytes>maxBytes)){
            const oldest=entries.keys().next().value;bytes-=entries.get(oldest).bytes;entries.delete(oldest);
          }
          entries.set(key,entry);bytes+=entry.bytes;
        }
        return entry.value;
      });
      pending.set(key,promise);
      try{return {value:await promise,cache:'MISS'};}finally{pending.delete(key);}
    },
    stats(){return {items:entries.size,bytes,pending:pending.size};},
  };
}
module.exports={createDataCache};
