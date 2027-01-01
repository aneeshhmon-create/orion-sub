// Asks YouTube for a video's subtitles and seek-preview frames. Same answers as Orion's own /api/subs and
// /api/captions (functions/api/ in the Orion repo), which stay there as the fallback: keep the two in step.
import { ID_RE, json } from './util.mjs';

// The iPhone app's player request is the most reliable one; the Android app's is the second try.
const IOS = {
  nameId: 5,
  client: { clientName: 'IOS', clientVersion: '20.11.6', deviceMake: 'Apple', deviceModel: 'iPhone16,2', osName: 'iPhone', osVersion: '18.5.0.22F76' },
  agent: 'com.google.ios.youtube/20.11.6 (iPhone16,2; U; CPU iOS 18_5 like Mac OS X;)',
};
const ANDROID = {
  nameId: 3,
  client: { clientName: 'ANDROID', clientVersion: '21.29.366', androidSdkVersion: 33 },
  agent: 'com.google.android.youtube/21.29.366 (Linux; U; Android 16; en_US; SM-S908E Build/TP1A.220624.014) gzip',
};

async function askPlayer(videoId, { nameId, client, agent }) {
  const res = await fetch('https://www.youtube.com/youtubei/v1/player', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': agent,
      'X-Youtube-Client-Name': String(nameId),
      'X-Youtube-Client-Version': client.clientVersion,
      Origin: 'https://www.youtube.com',
      Referer: 'https://www.youtube.com/',
    },
    body: JSON.stringify({ context: { client: { ...client, hl: 'en', gl: 'US', utcOffsetMinutes: 0 } }, videoId }),
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.playabilityStatus?.status === 'OK' && data.streamingData ? data : null;
}

// The seek preview's sprite sheets. spec = "baseUrl|level0|level1|..." where a level is
// "w#h#count#cols#rows#intervalMs#name#sigh"; the last level is the largest.
function parseBoard(spec) {
  try {
    const parts = String(spec || '').split('|');
    if (parts.length < 2) return null;
    const level = parts.length - 2;
    const [w, h, count, cols, rows, ms, name, sigh] = parts[level + 1].split('#');
    const W = +w, H = +h, N = +count, C = +cols, R = +rows;
    if (!(W > 0 && H > 0 && N > 0 && C > 0 && R > 0)) return null;
    const urls = Array.from({ length: Math.ceil(N / (C * R)) }, (_, i) =>
      parts[0].replace('$L', level).replace('$N', name.replace('$M', i)) + '&sigh=' + encodeURIComponent(sigh));
    return { urls, w: W, h: H, cols: C, rows: R, count: N, interval: (+ms || 0) / 1000 };
  } catch {
    return null;
  }
}

/** GET /api/subs?id=VIDEO_ID  ->  { tracks: [{ lang, label, auto, base }], board } */
export async function subs(url) {
  const id = url.searchParams.get('id') || '';
  if (!ID_RE.test(id)) return json({ error: 'Invalid video ID.' }, 400);
  const data = (await askPlayer(id, IOS).catch(() => null)) || (await askPlayer(id, ANDROID).catch(() => null));
  if (!data) return json({ error: "YouTube wouldn't give this video's details." }, 502);
  const tracks = (data.captions?.playerCaptionsTracklistRenderer?.captionTracks || [])
    .filter((c) => c.baseUrl)
    .map((c) => ({
      lang: c.languageCode,
      label: c.name?.simpleText || c.name?.runs?.map((r) => r.text).join('') || c.languageCode,
      auto: c.kind === 'asr',
      base: c.baseUrl,
    }))
    .sort((a, b) => Number(a.auto) - Number(b.auto));   // written subtitles before auto-generated ones
  return json({ tracks, board: parseBoard(data.storyboards?.playerStoryboardSpecRenderer?.spec) });
}

/** GET /api/captions?url=SUBTITLE_ADDRESS  ->  that file, and nothing but YouTube's subtitle files */
export async function captions(url) {
  let target;
  try { target = new URL(url.searchParams.get('url')); } catch { return json({ error: 'Invalid URL.' }, 400); }
  const allowed = target.protocol === 'https:' && !target.port && ['www.youtube.com', 'youtube.com'].includes(target.hostname) && target.pathname === '/api/timedtext';
  if (!allowed) return json({ error: 'URL not from an allowed host.' }, 403);
  try {
    const res = await fetch(target, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'text/vtt, text/plain, */*' } });
    return new Response(await res.text(), {
      status: res.status,
      headers: {
        'content-type': res.headers.get('content-type') || 'text/vtt; charset=utf-8',
        'cache-control': res.ok ? 'public, max-age=3600' : 'no-store',
      },
    });
  } catch {
    return json({ error: 'Failed to fetch captions.' }, 502);
  }
}
