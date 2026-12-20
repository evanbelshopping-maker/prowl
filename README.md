# Prowl

Real-world hide and seek for iPhone (and any phone). Runners hide, hunters track them with
location pings, the zone shrinks, and caught runners join the pack.

It's a web app that installs to the home screen: no App Store, no accounts.

## Put it online (one time)
Upload this whole folder to any free static host that serves HTTPS (location needs HTTPS):
- GitHub Pages: make a repo, upload these files, Settings > Pages > Deploy from branch `main`.
- Netlify Drop: drag this folder onto app.netlify.com/drop.

## Play
1. Open the link on your iPhone in Safari. Share > Add to Home Screen.
2. Type your name, tap Create a hunt, tap Invite and send the link.
3. Friends open the link, type a name, tap Join. Allow location "While Using".
4. Tap a player's role to switch Hunter/Runner, pick the rules, Start.

Keep the app open on screen during a hunt: iPhones pause web apps when locked.

## How it works
No server of its own. Phones relay through two free public MQTT brokers (EMQX and HiveMQ),
and every message is AES-GCM encrypted with a key derived from the hunt code, which only
travels in the link's #fragment. The brokers only ever see scrambled data.
