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

## Round options
- Modes: Pack, Elimination, Fog, Duel, Squads, Assassin (secret targets, last one standing), Checkpoints (runners must reach every checkpoint the host places).
- Power-ups (optional): the host picks which are allowed, then each player picks 2 per side.
  Runners: Ghost, Decoy, Smoke screen, Double ping, Scout. Hunters: Radar, Sniff, Blackout, Quick ping.
- Final zone: a percentage of the border, or draw your own final zone and the border morphs into it.
- Final frenzy (optional): last 5 minutes ping every 30 seconds and the zone drops to its final size.
- Catch range (optional): a catch only counts when the two phones are close enough.
- Ready check and a 3-2-1 countdown, spoken announcements (Voice on/off per phone).
- After a round: replay of everyone's paths, and a crew leaderboard saved on each phone.
- The host can save rule sets under Saved rules and load them later.

## How it works
No server of its own. Phones relay through two free public MQTT brokers (EMQX and HiveMQ),
and every message is AES-GCM encrypted with a key derived from the hunt code, which only
travels in the link's #fragment. The brokers only ever see scrambled data.
