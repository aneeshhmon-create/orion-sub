# orion-sub

Fetches subtitles for [Orion](https://github.com/aneeshhmon-create/orion) over your home connection.

YouTube sometimes blocks Cloudflare's servers ("Sign in to confirm you're not a bot"), and then Orion's subtitles and
seek preview don't load. This small helper runs on a computer at home and fetches them from there. Orion asks it
first, and tries YouTube itself when the computer is off. The heading of the player's subtitle menu says which one
answered: **Your PC** or **Cloudflare**.

## Set it up
You need Linux with systemd, Node 24.2+, [cloudflared](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/),
and a domain on the Cloudflare account that runs your Orion.

```bash
# 1. get it, and make a secret that it shares with Orion
git clone https://github.com/aneeshhmon-create/orion-sub ~/Projects/orion-sub && cd ~/Projects/orion-sub
(umask 077; echo "SUBS_HELPER_TOKEN=$(openssl rand -hex 32)" > .env)

# 2. a tunnel from your domain to the helper
cloudflared tunnel login
cloudflared tunnel create orion-subs
cloudflared tunnel route dns orion-subs orion-subs.example.com
cp orion-subs.example.yml ~/.cloudflared/orion-subs.yml      # then fill in the tunnel id, your home folder and your address

# 3. run both at every login, and get the orion-subs command
#    (edit the paths in systemd/ first if node, cloudflared or this folder are somewhere else)
mkdir -p ~/.config/systemd/user ~/.local/bin
cp systemd/*.service ~/.config/systemd/user/
ln -s "$PWD/cli.mjs" ~/.local/bin/orion-subs
systemctl --user daemon-reload
orion-subs enable
```

Then tell Orion, from your copy of the Orion repository: the token from `.env`, and `https://orion-subs.example.com`.

```bash
npx wrangler secret put SUBS_HELPER_TOKEN
npx wrangler secret put SUBS_HELPER_URL
```

## Use it
```
orion-subs               is it working?
orion-subs test [video]  fetch real subtitles through it (a YouTube link or id)
orion-subs start         start it
orion-subs stop          stop it until the next login
orion-subs restart       restart it (do this after an update)
orion-subs enable        start it now and at every login
orion-subs disable       stop it and don't start it at login
orion-subs logs [-f]     recent log lines
```

## Good to know
- It listens only on this computer. The tunnel lets through only its two routes, and each request needs the token.
- It fetches nothing but video details and subtitle files from YouTube, and its log has no video ids.
- A VPN on this computer can get blocked the same way Cloudflare does.
- `npm test` runs the stubbed tests, without the network.

```
server.mjs    the helper: checks the token and answers /api/subs and /api/captions
youtube.mjs   asks YouTube
cli.mjs       the orion-subs command
systemd/      the two services
```
