# Game log

A phone web app for tracking the games you play each year and the date you complete them.
Everything is in `index.html`; there is no build step.

It runs as a Claude artifact and stores one record per game in the artifact's database
(`games/<id>`), so it needs to be opened there. Opening the file directly shows the
layout but can't load or save games.
