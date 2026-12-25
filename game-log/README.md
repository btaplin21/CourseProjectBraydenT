# Game log

A phone web app for tracking the games you play each year and the date you complete them,
with an account for each player.

## Run it

Needs Node.js 22.13 or newer. There is nothing to install.

    npm start        # http://localhost:3000
    npm test

## What is stored

A SQLite database, `data/game-log.db` by default, holds:

| Table | Contents |
| --- | --- |
| `users` | email, username, password hash (scrypt), favorite game |
| `sessions` | hashed sign-in tokens, valid for 30 days |
| `games` | each game's platform, status, dates, rating and review |
| `history` | a dated entry each time a game is added, completed, dropped, reviewed or deleted |

## Game names, posters and descriptions

`data-files/` lists about 184,000 games from every region. Any other name can still be typed.

| What | Where it comes from |
| --- | --- |
| Names, years, platforms, genres | [Wikidata](https://www.wikidata.org) (public domain, CC0) |
| Posters | Steam's store, or the game's Wikipedia article |
| Descriptions | The game's Wikipedia article (CC BY-SA, linked in the app), or Steam's store |

About 80% of the games have a poster source. The phone loads images straight from Steam and Wikipedia,
and asks Wikipedia for its own posters and descriptions; the rest is in `data-files/`. Posters belong to
the games' publishers. Games Steam labels adults-only get no Steam poster or description.

To refresh the list:

    node tools/build-catalog.js

## Put it online

Use a host that runs Node, serves HTTPS and has a **persistent disk**; without one, accounts
are lost on each redeploy. Run a single instance and set:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` (sign-in cookies are then sent over HTTPS only) |
| `DB_PATH` | a file on the persistent disk, such as `/data/game-log.db` |
| `TRUST_PROXY` | `1` if the host puts one proxy in front of the app, so attempt limits apply per visitor |
| `PORT` | usually set by the host |

### Railway

Set the service's root directory to `/game-log` and attach a volume (any mount path, such as
`/data`). No variables are needed: the app finds the volume itself, and refuses to start without one
so that data can't be lost on a restart.

## Not included yet

Emails aren't verified, and there is no "forgot password" link: both need an email-sending service.
