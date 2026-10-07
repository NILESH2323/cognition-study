// ---------------------------------------------------------------------------
// killswitch-demo.js — a tiny, self-contained LEARNING demo (not the real study)
//
// It shows the whole "kill switch / maintenance mode" pattern in one file:
//   1. a flag that says whether the service is active,
//   2. a gate that checks the flag and blocks the API when it's off,
//   3. an admin page, protected by a secret token, that flips the flag.
//
// Run it:   DEMO_TOKEN=my-secret node killswitch-demo.js
// Then open http://localhost:4000         (the "service")
//      and  http://localhost:4000/admin   (the on/off control)
//
// The flag lives in memory here, so it resets every time you restart — that is
// on purpose, to keep the demo simple. In a real app the flag would live
// somewhere that survives restarts (an env var, a file, or a database row), and
// WHERE it lives is what decides who can flip it. That's the main lesson.
// ---------------------------------------------------------------------------
const http = require('http');
const crypto = require('crypto');

const PORT = process.env.PORT || 4000;
const TOKEN = process.env.DEMO_TOKEN || 'let-me-in';   // the admin secret

// 1) THE FLAG. true = service answers normally, false = service is "killed".
let active = true;

// Constant-time compare, so the token can't be guessed by timing the response.
const tokenOk = t => {
  const a = Buffer.from(String(t || '')), b = Buffer.from(TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};
const send = (res, code, obj) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
};
const html = (res, body) => {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body);
};

// The page a normal visitor sees. It asks the API if the service is up.
const HOME = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Demo service</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem;text-align:center}
.ok{color:#1D9E75}.bad{color:#c0392b}h1{font-size:1.4rem}code{background:#f1f1f1;padding:.1em .4em;border-radius:4px}</style>
<h1>Demo service</h1>
<p id=state>Checking…</p>
<p><a href="/admin">Open the admin control →</a></p>
<script>
  // This is the "gate" seen from the front-end: a 500 means the service is off.
  fetch('/api/status',{cache:'no-store'}).then(r=>{
    const el=document.getElementById('state');
    if(r.ok){ el.textContent='✅ The service is RUNNING.'; el.className='ok'; }
    else { el.textContent='⛔ The service is OFF (API returned '+r.status+').'; el.className='bad'; }
  }).catch(()=>{document.getElementById('state').textContent='Could not reach the server.';});
</script>`;

// The admin control page. It is NOT hidden — it is just protected by the token.
const ADMIN = `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1">
<title>Admin control</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem}
input,button{font:inherit;padding:.6em .8em;border-radius:8px;border:1px solid #ccc}
button{cursor:pointer;border:0;color:#fff;margin-right:.5rem}
.on{background:#1D9E75}.off{background:#c0392b}#msg{margin-top:1rem;font-weight:600}</style>
<h1>Admin control</h1>
<p>Enter the admin token, then switch the service on or off.</p>
<p><input id=tok type=password placeholder="admin token" size=28></p>
<p><button class=on data-v=1>Turn ON</button><button class=off data-v=0>Turn OFF</button></p>
<p id=status>—</p><p id=msg></p>
<script>
  const msg=document.getElementById('msg'), status=document.getElementById('status');
  function refresh(){
    fetch('/api/flag?token='+encodeURIComponent(document.getElementById('tok').value))
      .then(r=>r.ok?r.json():Promise.reject(r.status))
      .then(d=>status.textContent='Service is currently: '+(d.active?'ON':'OFF'))
      .catch(e=>status.textContent=(e===401?'(enter a valid token to see status)':'error'));
  }
  document.querySelectorAll('button').forEach(b=>b.onclick=()=>{
    fetch('/api/flag',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({token:document.getElementById('tok').value,active:b.dataset.v==='1'})})
      .then(r=>r.json().then(d=>({ok:r.ok,d})))
      .then(({ok,d})=>{ msg.textContent = ok ? ('Done — service is now '+(d.active?'ON':'OFF')) : ('Failed: '+(d.error||'')); refresh(); });
  });
  document.getElementById('tok').addEventListener('change',refresh);
</script>`;

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');

  // --- the admin flag endpoint (reachable even when the service is "off",
  //     otherwise you could never turn it back on) ---
  if (url.pathname === '/api/flag') {
    if (req.method === 'GET') {
      if (!tokenOk(url.searchParams.get('token'))) return send(res, 401, { error: 'Unauthorized' });
      return send(res, 200, { active });
    }
    if (req.method === 'POST') {
      let body = '';
      req.on('data', c => { body += c; if (body.length > 1e4) req.destroy(); });
      req.on('end', () => {
        let b = {}; try { b = JSON.parse(body || '{}'); } catch (e) {}
        if (!tokenOk(b.token)) return send(res, 401, { error: 'Unauthorized' });
        active = !!b.active;                       // <-- the flag is flipped here
        console.log('[admin] service set to', active ? 'ON' : 'OFF');
        send(res, 200, { active });
      });
      return;
    }
  }

  // --- THE GATE: when the flag is off, the API is dead. ---
  if (!active && url.pathname.startsWith('/api/')) {
    return send(res, 500, { error: 'Service unavailable' });
  }

  // A normal API endpoint the front page checks.
  if (url.pathname === '/api/status') return send(res, 200, { ok: true });

  // Pages.
  if (url.pathname === '/') return html(res, HOME);
  if (url.pathname === '/admin') return html(res, ADMIN);

  send(res, 404, { error: 'Not found' });
}).listen(PORT, () => {
  console.log('Demo running on http://localhost:' + PORT);
  console.log('Admin page:      http://localhost:' + PORT + '/admin');
  console.log('Admin token:     ' + TOKEN + '   (set DEMO_TOKEN to change it)');
});
