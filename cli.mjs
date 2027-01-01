#!/usr/bin/env node
// orion-subs: look after the subtitle helper and its tunnel from the terminal (Linux, systemd user services).
// Put it on your PATH:  ln -s "$PWD/cli.mjs" ~/.local/bin/orion-subs
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractId } from './util.mjs';

const HELPER = 'orion-subs-helper', TUNNEL = 'orion-subs-tunnel', UNITS = [HELPER, TUNNEL];
const HELP = `orion-subs: the subtitle helper for Orion

  orion-subs               is it working?
  orion-subs test [video]  fetch real subtitles through it (a YouTube link or id)
  orion-subs start         start it
  orion-subs stop          stop it until the next login (Orion falls back to Cloudflare)
  orion-subs restart       restart it
  orion-subs enable        start it now and at every login
  orion-subs disable       stop it and don't start it at login
  orion-subs logs [-f]     recent log lines (-f keeps following)`;

const tty = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
const green = paint(32), red = paint(31), dim = paint(2);
const line = (ok, name, text) => console.log(`${ok ? green('●') : red('●')} ${name.padEnd(9)}${text}`);

const run = (cmd, args, opts = {}) => spawnSync(cmd, args, { encoding: 'utf8', ...opts });
const systemctl = (...args) => run('systemctl', ['--user', ...args]);

function config() {
  const env = fileURLToPath(new URL('.env', import.meta.url));
  const yml = join(homedir(), '.cloudflared', 'orion-subs.yml');
  const read = (file, re) => (existsSync(file) ? readFileSync(file, 'utf8').match(re)?.[1] : '') || '';
  const port = read(env, /^SUBS_HELPER_PORT=(\d+)/m) || '7843';
  return {
    token: read(env, /^SUBS_HELPER_TOKEN=(\S+)/m),
    helper: `http://127.0.0.1:${port}`,
    tunnel: 'http://' + (read(yml, /^metrics:\s*([\w.:-]+)/m) || '127.0.0.1:20241'),   // cloudflared's own status page
    host: read(yml, /^\s*-?\s*hostname:\s*([\w.-]+)/m),
  };
}

/** One request on this computer: { status, data, ms }, or { error } when nothing answered. */
async function ask(base, path, token) {
  const t = Date.now();
  try {
    const r = await fetch(base + path, { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10000) });
    return { status: r.status, data: await r.json().catch(() => null), ms: Date.now() - t };
  } catch (e) {
    return { error: e.name === 'TimeoutError' ? 'no answer' : e.cause?.code || e.message };
  }
}

/** Counts the helper's log lines ("200 GET /api/subs 312ms"): served, and failed on YouTube's side. */
export function countLog(text) {
  const codes = [...text.matchAll(/^(\d{3}) GET \/api\/(?:subs|captions)\b/gm)].map((m) => +m[1]);
  return { served: codes.filter((c) => c === 200).length, failed: codes.filter((c) => c === 429 || c >= 500).length };
}

// Both are asked on this computer, so a network whose DNS doesn't know the tunnel's address can't raise a false alarm.
async function check() {
  const { token, helper, tunnel, host } = config();
  // a made-up id: the helper turns it down (400) without asking YouTube, which shows it is up and the token fits
  const [a, b] = await Promise.all([ask(helper, '/api/subs?id=ping', token), ask(tunnel, '/ready', '')]);
  return { a, b, host, helperUp: a.status === 400, links: b.status === 200 ? b.data?.readyConnections || 0 : 0 };
}

async function status() {
  const { a, b, host, helperUp, links } = await check();
  const why = (r) => (r.status === 401 ? 'token refused' : r.status === 503 ? 'not connected to Cloudflare' : r.error === 'ECONNREFUSED' ? 'not running' : r.error || 'HTTP ' + r.status);
  const state = (u) => systemctl('is-active', u).stdout.trim() || 'unknown';
  line(helperUp, 'Helper', helperUp ? 'running' : `${why(a)} (service ${state(HELPER)})`);
  line(links > 0, 'Tunnel', links ? `connected to Cloudflare  ${dim(host)}` : `${why(b)} (service ${state(TUNNEL)})`);
  const auto = UNITS.every((u) => systemctl('is-enabled', u).stdout.trim() === 'enabled');
  console.log(`  ${'At login'.padEnd(9)}${auto ? 'starts by itself' : 'does not start by itself'}`);
  const n = countLog(run('journalctl', ['--user', '-u', HELPER, '--since', 'today', '-o', 'cat', '--no-pager']).stdout || '');
  console.log(`  ${'Today'.padEnd(9)}${n.served} served, ${n.failed} failed`);
  const ok = helperUp && links > 0;
  console.log(ok ? '\nSubtitles come from this PC.' : '\nSubtitles fall back to Cloudflare. To bring it back: orion-subs restart');
  return ok ? 0 : 1;
}

async function test(video = 'dQw4w9WgXcQ') {
  const id = extractId(video);
  if (!id) { console.error('Not a YouTube video link or id: ' + video); return 2; }
  const { token, helper: base } = config();
  const list = await ask(base, '/api/subs?id=' + id, token);
  if (list.status !== 200) { line(false, 'List', list.data?.error || list.error || 'HTTP ' + list.status); return 1; }
  const { tracks, board } = list.data;
  line(true, 'List', `${tracks.length} subtitle track${tracks.length === 1 ? '' : 's'}, ${list.ms} ms`);
  console.log(`  ${'Preview'.padEnd(9)}${board ? 'seek preview available' : 'no seek preview for this video'}`);
  if (!tracks.length) { console.log('\nThis video has no subtitles.'); return 0; }
  const u = new URL(tracks[0].base);
  u.searchParams.set('fmt', 'json3');
  const cues = await ask(base, '/api/captions?url=' + encodeURIComponent(u), token);
  const lines = (cues.data?.events || []).filter((e) => e.segs).map((e) => e.segs.map((s) => s.utf8 || '').join('').trim()).filter(Boolean);
  const ok = cues.status === 200 && lines.length > 0;
  line(ok, 'Text', ok ? `${tracks[0].label}, ${lines.length} lines, ${cues.ms} ms` : cues.data?.error || cues.error || `HTTP ${cues.status}, no lines`);
  if (ok) console.log(dim(`  “${lines[0].replace(/\s+/g, ' ')}”`));
  return ok ? 0 : 1;
}

function control(verb) {
  const now = verb === 'enable' || verb === 'disable' ? ['--now'] : [];
  const r = systemctl(verb, ...now, ...UNITS);
  if (r.status) { console.error((r.stderr || r.error?.message || 'systemctl failed').trim()); return 1; }
  console.log({ start: 'Started.', stop: 'Stopped until the next login. Subtitles fall back to Cloudflare.', restart: 'Restarted.',
    enable: 'Started, and will start at every login.', disable: 'Stopped, and will not start at login. Subtitles fall back to Cloudflare.' }[verb]);
  return 0;
}

async function startAnd(verb) {
  const code = control(verb);
  if (code) return code;
  // the tunnel takes a few seconds to connect
  for (const end = Date.now() + 15000; Date.now() < end;) {
    const { helperUp, links } = await check();
    if (helperUp && links) break;
    await new Promise((done) => setTimeout(done, 500));
  }
  return status();
}

function logs(args) {
  const follow = args.includes('-f');
  return run('journalctl', ['--user', ...UNITS.flatMap((u) => ['-u', u]), '-n', '30', follow ? '-f' : '--no-pager'], { stdio: 'inherit' }).status ?? 1;
}

async function main([cmd = 'status', ...args]) {
  switch (cmd) {
    case 'status': return status();
    case 'test': return test(args[0]);
    case 'start': case 'restart': case 'enable': return startAnd(cmd);
    case 'stop': case 'disable': return control(cmd);
    case 'logs': return logs(args);
    case 'help': case '-h': case '--help': console.log(HELP); return 0;
    default: console.error(`Unknown command: ${cmd}\n\n${HELP}`); return 2;
  }
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
