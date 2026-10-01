# Cognition Shift Study — web app

Zero dependencies. Needs Node 18+.

## Run locally
    ANTHROPIC_API_KEY=sk-ant-... ADMIN_TOKEN=pick-a-secret node server.js
    # open http://localhost:3000

## Deploy (Render / Railway / Fly.io)
1. Push this folder to a GitHub repo.
2. Create a new Web Service from the repo. Build command: none. Start command: `npm start`.
3. Set env vars: `OPENAI_API_KEY` (or `ANTHROPIC_API_KEY`), `ADMIN_TOKEN`, optional `MODEL` (default claude-sonnet-5-5).
4. Responses are saved to `data/responses.jsonl`. Hosts with ephemeral disks wipe this on redeploy, so attach a persistent disk and set `DATA_DIR` to its mount path.

## Get your data
    https://YOUR-APP/api/export?token=YOUR_ADMIN_TOKEN     (one JSON record per line)

The persuasion prompt and evidence bank live only on the server (prompt.js); participants never receive them.

## Free hosting (Render free + Supabase free + UptimeRobot)
Render's free tier sleeps after 15 min idle and wipes local files, so:
1. Supabase (free): create a project, run in SQL editor:
       create table responses (id uuid primary key, data jsonb not null, created_at timestamptz default now());
       alter table responses enable row level security;   -- server uses the service key, so no public access
   Copy Project URL and the service_role key (Settings → API).
2. Render: New Web Service → Free plan, start command `npm start`, env vars
   `ANTHROPIC_API_KEY`, `ADMIN_TOKEN`, `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`.
3. UptimeRobot (free): HTTP monitor on your Render URL every 5 min — keeps it awake 24/7.
Without the SUPABASE_* vars the server falls back to data/responses.jsonl.

## Google Sheet (optional, easiest way to view data)
1. Create a Google Sheet → Extensions → Apps Script → paste google-sheet.gs, change SECRET.
2. Deploy → New deployment → Web app (Execute as: Me, Who has access: Anyone) → copy the URL.
3. In Render set `GOOGLE_SHEET_URL` (that URL) and `GOOGLE_SHEET_SECRET` (same SECRET).
Each participant becomes one row. Works alongside Supabase; a submit succeeds if either saves.
