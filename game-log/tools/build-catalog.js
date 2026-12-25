// Rebuilds data-files/games.tsv.gz, the list behind the game name suggestions, from Wikidata (CC0).
// Run: node tools/build-catalog.js
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { words } from '../catalog.js';

// Video games, expansions, compilations, editions, remasters, remakes, episodes, mobile games,
// role-playing games, interactive films, online games, browser games, bundles, arcade games.
const KINDS = 'Q7889 Q209163 Q16070115 Q60997816 Q65963104 Q4393107 Q90181054 Q1121542 Q744038 Q1635956 Q116634 Q848991 Q96240590 Q192851';
// Cancelled, nonexistent and abandoned games, pachinko and pachi-slo machines.
const NOT = 'Q61475894 Q73548809 Q64170508 Q836661 Q2156242';
const wd = ids => ids.split(' ').map(id => 'wd:' + id).join(' ');
const GAME = `VALUES ?kind { ${wd(KINDS)} } ?g wdt:P31 ?kind .`;

// Short names people type; every other platform keeps its Wikidata name.
const SHORT = {
  Q1406: 'PC', Q16338: 'PC', Q751046: 'PC', Q14116: 'Mac', Q43627: 'Mac', Q75687: 'Mac', Q13522376: 'Mac', Q388: 'Linux',
  Q170434: 'DOS', Q48493: 'iOS', Q94: 'Android', Q10677: 'PS1', Q10680: 'PS2', Q10683: 'PS3', Q5014725: 'PS4', Q63184502: 'PS5',
  Q170325: 'PSP', Q188808: 'PS Vita', Q132020: 'Xbox', Q48263: 'Xbox 360', Q13361286: 'Xbox One', Q98973368: 'Xbox Series X/S',
  Q19610114: 'Switch', Q172742: 'NES', Q491640: 'NES', Q183259: 'SNES', Q184839: 'N64', Q182172: 'GameCube', Q203597: '3DS',
  Q170323: 'DS', Q188642: 'Game Boy Advance', Q192851: 'Arcade', Q6368: 'Browser', Q848991: 'Browser', Q10676: 'Sega Genesis',
};
const TIDY = { 'Nintendo Switch 2': 'Switch 2', 'Commodore Amiga': 'Amiga' };
const VAGUE = new Set(['Q7889', 'Q174666', 'Q193321', 'Q17517']); // "video game", "cross-platform" and so on

async function ask(select, where, tail = '') {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch('https://query.wikidata.org/sparql', {
        method: 'POST',
        headers: { accept: 'text/tab-separated-values', 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'game-log-catalog/1.0' },
        body: new URLSearchParams({ query: `SELECT ${select} WHERE { ${where} } ${tail}` }),
      });
      if (!r.ok) throw Error('Wikidata answered ' + r.status);
      const text = await r.text();
      if (/\n\tat java|TimeoutException/.test(text)) throw Error('Wikidata cut the answer short');
      return text.trim().split('\n').slice(1).map(line => {
        const [id, value = ''] = line.split('\t');
        const plain = value.match(/^"(.*)"(@[\w-]+)?(\^\^.*)?$/)?.[1].replace(/\\(.)/g, (_, c) => 'tnr'.includes(c) ? ' ' : c);
        return [id.match(/Q\d+/)[0], plain ?? value.match(/Q\d+/)?.[0] ?? value];
      });
    } catch (e) {
      if (attempt === 4) throw e;
      console.warn(`${e.message}; trying again`);
      await new Promise(done => setTimeout(done, attempt * 5000));
    }
  }
}
const label = (of, lang) => `${of} rdfs:label ?v FILTER(LANG(?v) = '${lang}')`;
// Three at a time: Wikidata cuts answers short when it is asked for too much at once.
const queue = [
  ['?g ?v', GAME + label('?g', 'en')],
  ['?g ?v', GAME + label('?g', 'mul')],
  ['?g ?v', GAME + '?g wikibase:sitelinks ?v FILTER(?v > 0)'],
  ['?g (MIN(YEAR(?d)) AS ?v)', GAME + '?g wdt:P577 ?d', 'GROUP BY ?g'],
  ['?g ?v', GAME + '?g wdt:P400 wd:Q1406 BIND(wd:Q1406 AS ?v)'],
  ['?g ?v', GAME + '?g wdt:P400 ?v FILTER(?v != wd:Q1406)'],
  ['?g ?v', GAME + "?g wikibase:sitelinks ?n FILTER(?n > 2) ?g skos:altLabel ?v FILTER(LANG(?v) = 'en')"],
  ['?g ?v', GAME + "?g wikibase:sitelinks ?n FILTER(?n > 2) ?g skos:altLabel ?v FILTER(LANG(?v) = 'mul')"],
  ['?g', `VALUES ?kind { ${wd(NOT)} } ?g wdt:P31 ?kind`],
];
const answers = [];
await Promise.all([0, 1, 2].map(async () => {
  for (let i; (i = answers.length) < queue.length;) { answers.push(null); answers[i] = await ask(...queue[i]); }
}));
const [en, mul, links, dates, onWindows, onOther, aliasEn, aliasMul, not] = answers;
const platforms = [...onWindows, ...onOther].filter(([, p]) => !VAGUE.has(p));
const ids = [...new Set(platforms.map(([, p]) => p))].filter(p => !SHORT[p]).join(' ');
const names = { ...Object.fromEntries((await Promise.all(['mul', 'en'].map(l => ask('?g ?v', `VALUES ?g { ${wd(ids)} } ${label('?g', l)}`)))).flat()), ...SHORT };

const group = rows => rows.reduce((m, [id, v]) => (m.get(id)?.push(v) ?? m.set(id, [v]), m), new Map());
const known = new Map(links), year = new Map(dates), also = group([...aliasEn, ...aliasMul]), on = group(platforms), skip = new Set(not.map(([id]) => id));

const ROMAN = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10, xi: 11, xii: 12, xiii: 13, xiv: 14, xv: 15, xvi: 16 };
/** The ways one name may be typed: as is, "Pac-Man" as "pacman", and "Final Fantasy VII" with a 7. */
function spellings(name) {
  const all = [words(name), words(name.replace(/(?<=\S)[-.](?=\S)/g, ''))];
  return [...all, ...all.map(w => w.replace(/(?<= )[ivx]+\b/g, r => ROMAN[r] ?? r))];
}

const games = new Map();
for (const [id, name] of new Map([...mul, ...en])) {
  const title = name.replace(/\s+/g, ' ').trim();
  if (skip.has(id) || !words(title) || title.length > 120) continue;
  const g = { title, year: year.get(id) || '', known: +known.get(id) || 0, keys: [title, ...also.get(id) ?? []], on: (on.get(id) ?? []).map(p => TIDY[names[p]] ?? names[p]).filter(Boolean) };
  const same = games.get(words(title) + g.year);
  if (same) { same.known = Math.max(same.known, g.known); same.keys.push(...g.keys); same.on.push(...g.on); }
  else games.set(words(title) + g.year, g);
}
if (games.size < 150_000) throw Error(`Only ${games.size} games came back, so the list was left as it was`);

const lines = [...games.values()].sort((a, b) => b.known - a.known || (a.title < b.title ? -1 : 1)).map(g => {
  const keys = [...new Set(g.keys.flatMap(spellings))].filter(Boolean);
  return [`/ ${keys.join(' / ')} /`, g.title, g.year, [...new Set(g.on)].sort().join('|'), g.known].join('\t');
});
mkdirSync(new URL('../data-files/', import.meta.url), { recursive: true });
const packed = gzipSync(lines.join('\n'), { level: 9 });
writeFileSync(new URL('../data-files/games.tsv.gz', import.meta.url), packed);
console.log(`${lines.length} games, ${(packed.length / 1e6).toFixed(1)} MB`);
