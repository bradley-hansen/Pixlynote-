// Restore @digitalassetpro's avatar/photoURL to the baked DAP logo (identical to the
// 143,394-byte PNG that was still in accountCenters at 4:57 PM ET). DO NOT RUN until Go.
// Usage: node restore-digitalassetpro-avatar.js          # dry-run only
//        node restore-digitalassetpro-avatar.js --apply  # after Bradley says Go
'use strict';
const fs = require('fs');
const path = require('path');
const { GoogleAuth } = require('/workspace/pixlynote/privileged-grants-repo/node_modules/google-auth-library');
const BASE = 'https://firestore.googleapis.com/v1/projects/pixlynote/databases/(default)/documents';
const BLANK = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxMDAgMTAwIj48cmVjdCB3aWR0aD0iMTAwIiBoZWlnaHQ9IjEwMCIgZmlsbD0iI2Y1ZjVmNSIvPjxjaXJjbGUgY3g9IjUwIiBjeT0iMzgiIHI9IjE4IiBmaWxsPSIjY2NjY2NjIi8+PHBhdGggZD0iTTE4LDk0IGMwLTE4LDE0LTMwLDMyLTMwIHMzMiwxMiwzMiwzMCB6IiBmaWxsPSIjY2NjY2NjIi8+PC9zdmc+';
const APPLY = process.argv.includes('--apply');
function dec(v) { return !v ? undefined : 'stringValue' in v ? v.stringValue : 'integerValue' in v ? Number(v.integerValue) : 'arrayValue' in v ? (v.arrayValue.values || []).map(dec) : 'mapValue' in v ? Object.fromEntries(Object.entries((v.mapValue.fields || {})).map(([k, x]) => [k, dec(x)])) : v; }
function kind(s) {
  if (typeof s !== 'string' || !s) return 'empty';
  if (s === BLANK) return 'BLANK_SILHOUETTE';
  if (s.startsWith('data:image/png')) return 'png-data(' + s.length + ')';
  return 'other(' + s.length + ')';
}
function bakedLogo() {
  const html = fs.readFileSync(path.resolve(__dirname, '../../index.html'), 'utf8');
  const m = html.match(/const DIGITAL_ASSET_PRO_AVATAR = "([^"]+)"/);
  if (!m) throw new Error('could not read DIGITAL_ASSET_PRO_AVATAR from index.html');
  return m[1];
}
(async () => {
  const logo = bakedLogo();
  const a = new GoogleAuth({ credentials: JSON.parse(process.env.FIREBASE_SA_JSON), scopes: ['https://www.googleapis.com/auth/datastore'] });
  const c = await a.getClient();
  const H = { Authorization: 'Bearer ' + (await c.getAccessToken()).token, 'Content-Type': 'application/json' };
  const userR = await fetch(BASE + '/users/digitalassetpro', { headers: H });
  const userJ = await userR.json();
  const user = Object.fromEntries(Object.entries(userJ.fields || {}).map(([k, v]) => [k, dec(v)]));
  const plan = {
    apply: APPLY,
    username: 'digitalassetpro',
    currentAvatar: kind(user.avatar),
    currentPhotoURL: kind(user.photoURL),
    planned: { avatar: 'DIGITAL_ASSET_PRO_AVATAR png-data(' + logo.length + ')', photoURL: 'same' }
  };
  console.log(JSON.stringify(plan, null, 2));
  if (user.avatar === logo && user.photoURL === logo) { console.log('already restored; no write'); return; }
  if (!APPLY) { console.log('dry-run only (pass --apply after Go)'); return; }
  const body = { fields: { avatar: { stringValue: logo }, photoURL: { stringValue: logo } } };
  const w = await fetch(BASE + '/users/digitalassetpro?updateMask.fieldPaths=avatar&updateMask.fieldPaths=photoURL&currentDocument.exists=true',
    { method: 'PATCH', headers: H, body: JSON.stringify(body) });
  if (!w.ok) throw new Error('users write ' + w.status + ' ' + (await w.text()).slice(0, 300));
  console.log('wrote users/digitalassetpro avatar+photoURL');
  // Account Center: patch only the digitalassetpro entry's avatar, leave bradley_hansen alone.
  const acR = await fetch(BASE + '/accountCenters/digitalassetpro', { headers: H });
  if (acR.ok) {
    const acJ = await acR.json();
    const ac = Object.fromEntries(Object.entries(acJ.fields || {}).map(([k, v]) => [k, dec(v)]));
    const accounts = Array.isArray(ac.accounts) ? ac.accounts : [];
    const next = accounts.map((ent) => {
      if (!ent || String(ent.username || '').toLowerCase() !== 'digitalassetpro') return ent;
      return Object.assign({}, ent, { avatar: logo });
    });
    function encVal(v) { return { stringValue: String(v) }; }
    const encAccounts = { arrayValue: { values: next.map((ent) => {
      const fields = {};
      Object.entries(ent).forEach(([k, v]) => { if (v != null) fields[k] = encVal(v); });
      return { mapValue: { fields } };
    }) } };
    const acW = await fetch(BASE + '/accountCenters/digitalassetpro?updateMask.fieldPaths=accounts&currentDocument.exists=true',
      { method: 'PATCH', headers: H, body: JSON.stringify({ fields: { accounts: encAccounts } }) });
    if (!acW.ok) throw new Error('accountCenter write ' + acW.status + ' ' + (await acW.text()).slice(0, 300));
    console.log('updated accountCenters/digitalassetpro digitalassetpro entry only');
  }
})().catch((e) => { console.error('FAILED', e.message); process.exit(1); });
