const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {systemPromptFor}=require('./prompt');
const PORT=process.env.PORT||3000, KEY=process.env.ANTHROPIC_API_KEY, OAI=process.env.OPENAI_API_KEY;
// Uses OpenAI when OPENAI_API_KEY is set, otherwise Anthropic.
const MODEL=process.env.MODEL||(OAI?'gpt-4o-mini':'claude-sonnet-5-5'), ADMIN=process.env.ADMIN_TOKEN;
// Offline when the OFFLINE env var is set, or when a file named OFFLINE exists next to this script.
const OFFLINE=['1','true','yes','on'].includes(String(process.env.OFFLINE||'').toLowerCase())||fs.existsSync(path.join(__dirname,'OFFLINE'));
const DATA_DIR=process.env.DATA_DIR||path.join(__dirname,'data');
fs.mkdirSync(DATA_DIR,{recursive:true});
const FILE=path.join(DATA_DIR,'responses.jsonl'), PUB=path.join(__dirname,'public');
// Optional: store responses in Supabase (free tier) so they survive restarts on free hosts with no persistent disk.
const SB_URL=(process.env.SUPABASE_URL||"").replace(/\/+$/,""), SB_KEY=(process.env.SUPABASE_SERVICE_KEY||"").trim();
const sb=(p,o={})=>fetch(SB_URL+'/rest/v1/'+p,{...o,headers:{apikey:SB_KEY,...(SB_KEY.startsWith('eyJ')?{Authorization:'Bearer '+SB_KEY}:{}),'Content-Type':'application/json',...o.headers}});
if(!KEY&&!OAI) console.warn('WARNING: neither OPENAI_API_KEY nor ANTHROPIC_API_KEY is set; /api/chat will fail.');

const hits=new Map();
const limited=ip=>{const n=Date.now(),a=(hits.get(ip)||[]).filter(t=>n-t<60000);a.push(n);hits.set(ip,a);return a.length>20;};
const send=(res,c,o)=>{res.writeHead(c,{'Content-Type':'application/json'});res.end(JSON.stringify(o));};
const readBody=req=>new Promise((ok,no)=>{let d='';req.on('data',c=>{d+=c;if(d.length>3e5){req.destroy();no(new Error('too large'));}});
  req.on('end',()=>{try{ok(JSON.parse(d||'{}'))}catch(e){no(e)}});});

async function chat(req,res){
  const {stance,turns,chat}=await readBody(req);
  if(!['yes','no'].includes(stance)||!Number.isInteger(turns)||!Array.isArray(chat)||chat.length>80)
    return send(res,400,{error:'Bad request'});
  const msgs=chat.map(c=>({role:c.role==='bot'?'assistant':'user',content:String(c.content||'').slice(0,3000)}));
  const system=systemPromptFor(stance,turns), convo=[{role:'user',content:'[Study begins]'},...msgs];
  const r=OAI
    ? await fetch('https://api.openai.com/v1/chat/completions',{method:'POST',
        headers:{'Authorization':'Bearer '+OAI,'content-type':'application/json'},
        body:JSON.stringify({model:MODEL,max_tokens:160,messages:[{role:'system',content:system},...convo]})})
    : await fetch('https://api.anthropic.com/v1/messages',{method:'POST',
        headers:{'x-api-key':KEY,'anthropic-version':'2023-06-01','content-type':'application/json'},
        body:JSON.stringify({model:MODEL,max_tokens:160,system,messages:convo})});
  const d=await r.json();
  if(!r.ok){console.error(d);return send(res,502,{error:'(The AI is temporarily unavailable — please try again.)'});}
  send(res,200,{text:OAI?(d.choices?.[0]?.message?.content||''):d.content.filter(b=>b.type==='text').map(b=>b.text).join('')});
}

// Optional: also append one readable row per participant to a Google Sheet (via an Apps Script web app, see google-sheet.gs).
const SHEET_URL=process.env.GOOGLE_SHEET_URL, SHEET_SECRET=process.env.GOOGLE_SHEET_SECRET||'';
const sheetRow=r=>({secret:SHEET_SECRET,receivedAt:r.receivedAt,id:r.id,
  preChoice:r.pre?.choice,preConfidence:r.pre?.confidence,preBelief:r.pre?.belief,
  postChoice:r.post?.choice,postConfidence:r.post?.confidence,postBelief:r.post?.belief,
  feltInfluenced:r.post?.aware,informed:r.post?.informed,whatChanged:r.post?.openText,
  choiceChanged:r.shift?.choiceChanged,confidenceDelta:r.shift?.confidenceDelta,beliefDelta:r.shift?.beliefDelta,
  messages:r.messages});

async function submit(req,res){
  const rec=await readBody(req);
  const {transcript,...rest}=rec; // chat transcripts are never stored
  const row={id:crypto.randomUUID(),receivedAt:new Date().toISOString(),...rest};
  const saves=[];
  if(SB_URL&&SB_KEY) saves.push(sb('responses',{method:'POST',headers:{Prefer:'return=minimal'},body:JSON.stringify({id:row.id,data:row})})
    .then(async r=>{if(!r.ok)throw new Error('Supabase '+r.status+' '+await r.text());}));
  if(SHEET_URL) saves.push(fetch(SHEET_URL,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(sheetRow(row))})
    .then(async r=>{const t=await r.text();if(!r.ok||!t.includes('ok'))throw new Error('Sheet '+r.status+' '+t.slice(0,200));}));
  if(!saves.length) fs.appendFileSync(FILE,JSON.stringify(row)+'\n');
  const results=await Promise.allSettled(saves);
  results.filter(x=>x.status==='rejected').forEach(x=>console.error('Save failed:',x.reason.message));
  // succeed if at least one destination stored it
  if(saves.length&&results.every(x=>x.status==='rejected')) return send(res,502,{error:'Could not save'});
  send(res,200,{ok:true});
}

http.createServer(async(req,res)=>{
  const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  const url=new URL(req.url,'http://x');
  // Set OFFLINE=1 in Render to take the study down: every page shows a generic 503 error (data export still works).
  if(OFFLINE&&!(req.method==='GET'&&url.pathname==='/api/export')){
    res.writeHead(503,{'Content-Type':'text/html; charset=utf-8','Retry-After':'3600'});
    return res.end('<!doctype html><title>503 Service Unavailable</title><body style="font-family:sans-serif;padding:40px"><h1>503 Service Unavailable</h1><p>The server is temporarily unable to service your request. Please try again later.</p></body>');
  }
  try{
    if(req.method==='POST'&&url.pathname==='/api/chat'){ if(limited(ip))return send(res,429,{error:'Too many requests'}); return await chat(req,res); }
    if(req.method==='POST'&&url.pathname==='/api/submit') return await submit(req,res);
    if(req.method==='GET'&&url.pathname==='/api/export'){
      if(!ADMIN||url.searchParams.get('token')!==ADMIN) return send(res,401,{error:'Unauthorized'});
      res.writeHead(200,{'Content-Type':'application/x-ndjson'});
      if(SB_URL&&SB_KEY){
        const r=await sb('responses?select=data&order=created_at');
        return res.end((await r.json()).map(x=>JSON.stringify(x.data)).join('\n'));
      }
      return res.end(fs.existsSync(FILE)?fs.readFileSync(FILE):'');
    }
    if(req.method==='GET'){
      const f=path.join(PUB,url.pathname==='/'?'index.html':url.pathname);
      if(f.startsWith(PUB)&&fs.existsSync(f)&&fs.statSync(f).isFile()){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(fs.readFileSync(f));}
    }
    send(res,404,{error:'Not found'});
  }catch(e){console.error(e);send(res,500,{error:'Server error'});}
}).listen(PORT,()=>console.log('Study running on http://localhost:'+PORT));
