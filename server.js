const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {systemPromptFor}=require('./prompt');
const PORT=process.env.PORT||3000, KEY=process.env.ANTHROPIC_API_KEY, OAI=process.env.OPENAI_API_KEY;
// Uses OpenAI when OPENAI_API_KEY is set, otherwise Anthropic.
const MODEL=process.env.MODEL||(OAI?'gpt-4o-mini':'claude-sonnet-5-5'), ADMIN=process.env.ADMIN_TOKEN;
// Offline when the OFFLINE env var is set, or when a file named OFFLINE exists next to this script.
const OFFLINE=['1','true','yes','on'].includes(String(process.env.OFFLINE||'').toLowerCase())||fs.existsSync(path.join(__dirname,'OFFLINE'));
// Kill switch: KILL_SWITCH_ENABLED=true starts the study switched off (every page and API returns 404).
// The control page at KILL_SWITCH_PATH/panel flips it while running; every action needs KILL_SWITCH_TOKEN.
const CONTROL_TOKEN=process.env.KILL_SWITCH_TOKEN, CONTROL_PATH=process.env.KILL_SWITCH_PATH||'/control-7f3a91';
let KILL_SWITCH=String(process.env.KILL_SWITCH_ENABLED||'false').toLowerCase()==='true';
const RENDER_API_KEY=process.env.RENDER_API_KEY, RENDER_SERVICE_ID=process.env.RENDER_SERVICE_ID;
const DATA_DIR=process.env.DATA_DIR||path.join(__dirname,'data');
fs.mkdirSync(DATA_DIR,{recursive:true});
const FILE=path.join(DATA_DIR,'responses.jsonl'), PUB=path.join(__dirname,'public');
// Optional: store responses in Supabase (free tier) so they survive restarts on free hosts with no persistent disk.
const SB_URL=(process.env.SUPABASE_URL||"").replace(/\/+$/,""), SB_KEY=(process.env.SUPABASE_SERVICE_KEY||"").trim();
const sb=(p,o={})=>fetch(SB_URL+'/rest/v1/'+p,{...o,headers:{apikey:SB_KEY,...(SB_KEY.startsWith('eyJ')?{Authorization:'Bearer '+SB_KEY}:{}),'Content-Type':'application/json',...o.headers}});
if(!KEY&&!OAI) console.warn('WARNING: neither OPENAI_API_KEY nor ANTHROPIC_API_KEY is set; /api/chat will fail.');

const hits=new Map();
const limited=ip=>{const n=Date.now(),a=(hits.get(ip)||[]).filter(t=>n-t<60000);a.push(n);hits.set(ip,a);return a.length>20;};
// Sent on every response: block MIME sniffing, clickjacking, and referrer leakage.
const SEC={'X-Content-Type-Options':'nosniff','X-Frame-Options':'SAMEORIGIN','Referrer-Policy':'no-referrer'};
// Constant-time token compare so a wrong admin token can't be guessed by timing.
const tokenOk=t=>{const a=Buffer.from(String(t||'')),b=Buffer.from(String(ADMIN||''));return !!ADMIN&&a.length===b.length&&crypto.timingSafeEqual(a,b);};
const send=(res,c,o)=>{res.writeHead(c,{'Content-Type':'application/json',...SEC});res.end(JSON.stringify(o));};
const readBody=req=>new Promise((ok,no)=>{let d='';req.on('data',c=>{d+=c;if(d.length>3e5){req.destroy();no(new Error('too large'));}});
  req.on('end',()=>{try{ok(JSON.parse(d||'{}'))}catch(e){no(e)}});});

const sameSecret=(a,b)=>{const x=Buffer.from(String(a||'')),y=Buffer.from(String(b||''));return !!b&&x.length===y.length&&crypto.timingSafeEqual(x,y);};
const notFound=res=>send(res,404,{error:'Not found'});
async function control(req,res,url){
  const action=url.pathname.slice(CONTROL_PATH.length).replace(/^\//,'')||'status';
  // The panel page holds no secrets; the token is typed into it and checked here on every action.
  if(req.method==='GET'&&action==='panel'&&CONTROL_TOKEN){
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store',...SEC});
    return res.end(fs.readFileSync(path.join(PUB,'control.html')));
  }
  let body={};
  try{ if(req.method==='POST') body=await readBody(req); }catch(e){ return send(res,400,{error:'Invalid request'}); }
  if(!sameSecret(body.token||req.headers['x-kill-switch-token'],CONTROL_TOKEN)) return notFound(res);
  if(req.method==='GET'&&action==='status') return send(res,200,{killSwitch:KILL_SWITCH,renderSuspendConfigured:!!(RENDER_API_KEY&&RENDER_SERVICE_ID)});
  if(req.method!=='POST') return send(res,405,{error:'Method not allowed'});
  if(action==='kill'){ KILL_SWITCH=true; console.warn('Kill switch ON'); return send(res,200,{ok:true,killSwitch:true}); }
  if(action==='resume'){ KILL_SWITCH=false; console.warn('Kill switch OFF'); return send(res,200,{ok:true,killSwitch:false}); }
  if(action==='suspend-render'){
    if(!RENDER_API_KEY||!RENDER_SERVICE_ID) return send(res,503,{error:'Render suspension is not configured'});
    const r=await fetch(`https://api.render.com/v1/services/${encodeURIComponent(RENDER_SERVICE_ID)}/suspend`,{method:'POST',headers:{Authorization:`Bearer ${RENDER_API_KEY}`,'Content-Type':'application/json'}});
    const t=await r.text();
    return send(res,r.status,{ok:r.ok,renderStatus:r.status,details:t.slice(0,1000)});
  }
  return notFound(res);
}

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
const sheetRow=r=>({secret:SHEET_SECRET,receivedAt:r.receivedAt,code:r.code,stance:r.stance,messages:r.messages,
  chatStartedAt:r.chatStartedAt,chatEndedAt:r.chatEndedAt});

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

// The pre/post tests are Google Forms. The page shows its own copy of the questions and this forwards the answers,
// so responses still land in each form's Responses tab. Only these forms and fields are accepted.
const GFORMS={
  pre:{id:'1FAIpQLSepIiiAXhFHlU1Sx-eVbquncRmOHnN8HxB303pTt0VA5aa0GQ',pages:'0,1,2',
    fields:['366340186','1643261661','160498188','295352639','661482662','416811017','686230596','659080513','95816155']},
  post:{id:'1FAIpQLSdLPDhyIZj1jdLWNwrTrdbp9x9f5q7x9Ib8SYYVXqTswNXvzQ',pages:'0,1',
    fields:['1785097053','20382376','1350150128','1253139118','146599306','853057517','892384064','1129697100','1110208790']},
};
async function formSubmit(req,res){
  const {form,answers}=await readBody(req), f=GFORMS[form];
  if(!f||!answers||typeof answers!=='object') return send(res,400,{error:'Bad request'});
  const body=new URLSearchParams({fvv:'1',pageHistory:f.pages});
  for(const [k,v] of Object.entries(answers)){
    const m=/^entry\.(\d+)(\.other_option_response)?$/.exec(k);
    if(!m||!f.fields.includes(m[1])) return send(res,400,{error:'Bad request'});
    body.append(k,String(v).slice(0,2000));
  }
  // Google answers 400 when a required question is missing or the form has changed
  const r=await fetch(`https://docs.google.com/forms/d/e/${f.id}/formResponse`,{method:'POST',body});
  if(!r.ok){console.error('Google Form',form,'rejected:',r.status);return send(res,502,{error:'Could not save'});}
  send(res,200,{ok:true});
}

http.createServer(async(req,res)=>{
  const ip=(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
  const url=new URL(req.url,'http://x');
  if(url.pathname===CONTROL_PATH||url.pathname.startsWith(CONTROL_PATH+'/'))
    return control(req,res,url).catch(e=>{console.error(e);send(res,500,{error:'Server error'});});
  if(KILL_SWITCH) return notFound(res);
  // Set OFFLINE=1 in Render (or add an OFFLINE file) to take the study down: pages still load, but every API call
  // fails with a generic 500, so the page shows an error and nothing is saved. Data export still works.
  if(OFFLINE&&url.pathname.startsWith('/api/')&&url.pathname!=='/api/export')
    return send(res,500,{error:'Internal Server Error'});
  if(req.method==='GET'&&url.pathname==='/api/status') return send(res,200,{ok:true});
  try{
    if(req.method==='POST'&&url.pathname==='/api/chat'){ if(limited(ip))return send(res,429,{error:'Too many requests'}); return await chat(req,res); }
    if(req.method==='POST'&&url.pathname==='/api/submit') return await submit(req,res);
    if(req.method==='POST'&&url.pathname==='/api/form'){ if(limited(ip))return send(res,429,{error:'Too many requests'}); return await formSubmit(req,res); }
    if(req.method==='GET'&&url.pathname==='/api/export'){
      if(!tokenOk(url.searchParams.get('token'))) return send(res,401,{error:'Unauthorized'});
      res.writeHead(200,{'Content-Type':'application/x-ndjson'});
      if(SB_URL&&SB_KEY){
        const r=await sb('responses?select=data&order=created_at');
        return res.end((await r.json()).map(x=>JSON.stringify(x.data)).join('\n'));
      }
      return res.end(fs.existsSync(FILE)?fs.readFileSync(FILE):'');
    }
    if(req.method==='GET'){
      const f=path.join(PUB,url.pathname==='/'?'index.html':url.pathname);
      if(f.startsWith(PUB)&&path.basename(f)!=='control.html'&&fs.existsSync(f)&&fs.statSync(f).isFile()){res.writeHead(200,{'Content-Type':'text/html; charset=utf-8',...SEC});return res.end(fs.readFileSync(f));}
    }
    send(res,404,{error:'Not found'});
  }catch(e){console.error(e);send(res,500,{error:'Server error'});}
}).listen(PORT,()=>console.log('Study running on http://localhost:'+PORT));
