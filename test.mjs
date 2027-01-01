// Stubbed tests: no network, no real YouTube.
import assert from 'node:assert/strict';
import { createHelper } from './server.mjs';
import { countLog } from './cli.mjs';
import { extractId } from './util.mjs';

const realFetch = globalThis.fetch;
const TIMED = 'https://www.youtube.com/api/timedtext?v=dQw4w9WgXcQ&fmt=json3';
const player = {
  playabilityStatus: { status: 'OK' }, streamingData: {},
  captions: { playerCaptionsTracklistRenderer: { captionTracks: [
    { languageCode: 'en', kind: 'asr', name: { simpleText: 'English (auto-generated)' }, baseUrl: TIMED },
    { languageCode: 'de', name: { runs: [{ text: 'German' }] }, baseUrl: TIMED }] } },
  storyboards: { playerStoryboardSpecRenderer: { spec: 'https://i.ytimg.com/sb/x/storyboard3_L$L/$N.jpg?a=1|48#27#100#10#10#0#default#s0|160#90#30#5#5#2000#M$M#s1' } },
};
let seen = [], answer;
globalThis.fetch = async (url) => { seen.push(String(url)); return answer(String(url)); };
const normal = (u) => new Response(u.includes('/player') ? JSON.stringify(player) : '{"events":[]}');
answer = normal;

assert.throws(() => createHelper(''), 'refuses to run without a token');
const log = console.log; console.log = () => {};   // the helper's request log
const server = createHelper('s3cret');
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const ask = async (path, token = 's3cret', method = 'GET') => {
  seen = [];
  const r = await realFetch(`http://127.0.0.1:${server.address().port}/api/${path}`, { method, headers: token ? { authorization: 'Bearer ' + token } : {} });
  return { status: r.status, cache: r.headers.get('cache-control'), body: await r.json() };
};
const SUBS = 'subs?id=dQw4w9WgXcQ', captions = (u) => 'captions?url=' + encodeURIComponent(u);

// who may ask, and for what
for (const [path, token, method, status] of [[SUBS, '', 'GET', 401], [SUBS, 'wrong', 'GET', 401], ['list', 's3cret', 'GET', 404], [SUBS, 's3cret', 'POST', 405],
  ['subs?id=ping', 's3cret', 'GET', 400], ['captions', 's3cret', 'GET', 400], [captions('https://www.youtube.com/redirect?q=x'), 's3cret', 'GET', 403],
  [captions('http://www.youtube.com/api/timedtext'), 's3cret', 'GET', 403], [captions('https://www.youtube.com:8443/api/timedtext'), 's3cret', 'GET', 403],
  [captions('https://evil.com/api/timedtext'), 's3cret', 'GET', 403]]) {
  assert.equal((await ask(path, token, method)).status, status, `${method} ${path}`);
  assert.deepEqual(seen, [], 'nothing is fetched for it');
}

// the list and the seek preview
let r = await ask(SUBS);
assert.deepEqual(r.body.tracks.map((t) => [t.lang, t.label, t.auto]), [['de', 'German', false], ['en', 'English (auto-generated)', true]]);
assert.deepEqual(r.body.board, { w: 160, h: 90, cols: 5, rows: 5, count: 30, interval: 2,
  urls: [0, 1].map((i) => `https://i.ytimg.com/sb/x/storyboard3_L1/M${i}.jpg?a=1&sigh=s1`) });

// the text, with its address intact
r = await ask(captions(TIMED));
assert.deepEqual([r.status, r.cache, seen], [200, 'public, max-age=3600', [TIMED]]);

// YouTube refuses: an error (so Orion falls back), after trying both apps, and never cached
answer = () => new Response('{"playabilityStatus":{"status":"LOGIN_REQUIRED"}}');
r = await ask(SUBS);
assert.deepEqual([r.status, seen.length], [502, 2]);
answer = () => new Response('{}', { status: 429 });
r = await ask(captions(TIMED));
assert.deepEqual([r.status, r.cache], [429, 'no-store']);

server.closeAllConnections(); server.close();
globalThis.fetch = realFetch; console.log = log;

assert.deepEqual(countLog('subtitle helper on http://127.0.0.1:7843\n200 GET /api/subs 312ms\n200 GET /api/captions 90ms\n400 GET /api/subs 1ms\n429 GET /api/captions 80ms\n502 GET /api/subs 700ms\n401 GET /api/subs 0ms\n'),
  { served: 2, failed: 2 }, 'real answers only, not the status command\'s own checks');
assert.equal(extractId('https://youtu.be/dQw4w9WgXcQ?si=x'), 'dQw4w9WgXcQ');
assert.equal(extractId('nope'), null);

console.log('all tests passed');
