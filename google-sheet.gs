// Paste this into Extensions → Apps Script of your Google Sheet, then Deploy → New deployment → Web app
// (Execute as: Me, Who has access: Anyone). Put the web app URL in Render as GOOGLE_SHEET_URL.
const SECRET = 'CHANGE-ME'; // must match GOOGLE_SHEET_SECRET in Render

const COLUMNS = ['receivedAt','code','stance','messages','chatStartedAt','chatEndedAt'];

function doPost(e) {
  const d = JSON.parse(e.postData.contents);
  if (d.secret !== SECRET) return ContentService.createTextOutput('forbidden');
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  try {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheets()[0];
    if (sh.getLastRow() === 0) sh.appendRow(COLUMNS);
    sh.appendRow(COLUMNS.map(c => d[c] === undefined || d[c] === null ? '' : d[c]));
  } finally { lock.releaseLock(); }
  return ContentService.createTextOutput('ok');
}
