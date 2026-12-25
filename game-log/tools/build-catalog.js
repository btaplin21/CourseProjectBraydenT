// Rebuilds the game list in data-files/: names, dates and platforms from Wikidata (CC0), and posters
// and short descriptions from Steam's store. Wikipedia's are looked up by the app itself.
// Run: node tools/build-catalog.js
import { mkdirSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { packDetails, words } from '../catalog.js';
import { ask, steam } from './collect.js';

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

const label = (of, lang) => `${of} rdfs:label ?v FILTER(LANG(?v) = '${lang}')`;
const nicknames = lang => GAME + `?g wikibase:sitelinks ?n FILTER(?n > 2) ?g skos:altLabel ?v FILTER(LANG(?v) = '${lang}')`;
// Three at a time: Wikidata cuts answers short when it is asked for too much at once.
const queue = [
  ['en', '?g ?v', GAME + label('?g', 'en')],
  ['mul', '?g ?v', GAME + label('?g', 'mul')],
  ['links', '?g ?v', GAME + '?g wikibase:sitelinks ?v FILTER(?v > 0)'],
  ['dates', '?g (MIN(YEAR(?d)) AS ?v)', GAME + '?g wdt:P577 ?d', 'GROUP BY ?g'],
  ['on-windows', '?g ?v', GAME + '?g wdt:P400 wd:Q1406 BIND(wd:Q1406 AS ?v)'],
  ['on-other', '?g ?v', GAME + '?g wdt:P400 ?v FILTER(?v != wd:Q1406)'],
  ['alias-en', '?g ?v', nicknames('en')],
  ['alias-mul', '?g ?v', nicknames('mul')],
  ['not', '?g', `VALUES ?kind { ${wd(NOT)} } ?g wdt:P31 ?kind`],
  ['steam-ids', '?g ?v', '?g wdt:P1733 ?v'],
  ['wikipedia-titles', '?g ?v', GAME + '?a schema:about ?g; schema:isPartOf <https://en.wikipedia.org/>; schema:name ?v'],
  ['genres', '?g ?v', GAME + '?g wdt:P136 ?v'],
  ['developers', '?g ?v', '?g wdt:P178 ?v'],
  ['publishers', '?g ?v', '?g wdt:P123 ?v'],
];
const answers = {};
await Promise.all([0, 1, 2].map(async () => { for (let q; (q = queue.shift());) answers[q[0]] = await ask(...q); }));
const { en, mul, links, dates } = answers;

/** English names for a set of Wikidata items. */
async function namesOf(name, ids) {
  const all = [...new Set(ids)], found = {};
  for (let i = 0; i < all.length; i += 1500)
    for (const lang of ['mul', 'en'])
      Object.assign(found, Object.fromEntries(await ask(`${name}-${lang}-${i}`, '?g ?v', `VALUES ?g { ${wd(all.slice(i, i + 1500).join(' '))} } ${label('?g', lang)}`)));
  return found;
}
const known = new Map(links), year = new Map(dates), ours = new Set([...en, ...mul].map(([id]) => id)), skip = new Set(answers.not.map(([id]) => id));
const platforms = [...answers['on-windows'], ...answers['on-other']].filter(([, p]) => !VAGUE.has(p));
const names = { ...await namesOf('platform-names', platforms.map(([, p]) => p).filter(p => !SHORT[p])), ...SHORT };
const makers = kind => answers[kind].filter(([id]) => ours.has(id));
const companies = await namesOf('company-names', [...makers('developers'), ...makers('publishers')].map(([, c]) => c));
const genreNames = await namesOf('genre-names', answers.genres.map(([, g]) => g));

const group = rows => rows.reduce((m, [id, v]) => (m.get(id)?.push(v) ?? m.set(id, [v]), m), new Map());
const also = group([...answers['alias-en'], ...answers['alias-mul']]), on = group(platforms);
const genres = group(answers.genres), developers = group(makers('developers')), publishers = group(makers('publishers'));
const page = new Map(answers['wikipedia-titles']);
const appOf = new Map(answers['steam-ids'].filter(([id, app]) => ours.has(id) && /^\d+$/.test(app)).sort((a, b) => b[1] - a[1])); // the oldest listing wins
const store = await steam([...new Set(appOf.values())]);

const some = (list, names, max) => [...new Set((list ?? []).map(id => names[id]).filter(Boolean))].slice(0, max);
const plain = s => s.replace(/<[^>]*>/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
/** What the info screen shows. Adults-only games get no Steam poster or description. */
function detailsOf(id) {
  const app = appOf.get(id), item = store.get(app) ?? {};
  let shown = item.adult ? {} : item;
  // Steam names whoever made its version, which for older games is often not the original studio.
  const makersOf = (wikidata, steamNames) => {
    const original = some(wikidata.get(id), companies, 3);
    return page.has(id) && original.length ? original : steamNames?.length ? steamNames.slice(0, 3) : original;
  };
  const d = {
    about: plain(shown.about ?? ''), steam: shown.about ? +app : 0,
    by: makersOf(developers, item.by), from: makersOf(publishers, item.from),
    genres: some((genres.get(id) ?? []).filter(g => !/ with /.test(genreNames[g])), genreNames, 3),
  };
  // Steam's wide banner is a poor poster, so Wikipedia's box art is used instead when there is an article.
  if (page.has(id) && /header/.test(shown.art)) shown = { ...shown, art: '' };
  return { art: shown.art ? `${app}/${shown.art}` : '', details: Object.fromEntries(Object.entries(d).filter(([, v]) => v && v.length !== 0)) };
}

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
  const g = { id, wiki: page.get(id) ?? '', ...detailsOf(id), title, year: year.get(id) || '', known: +known.get(id) || 0, keys: [title, ...also.get(id) ?? []], on: (on.get(id) ?? []).map(p => TIDY[names[p]] ?? names[p]).filter(Boolean) };
  const same = games.get(words(title) + g.year);
  if (same) {
    // Two entries for one game: keep whichever poster, article and details are filled in.
    for (const k of ['wiki', 'art']) same[k] ||= g[k];
    same.details = { ...g.details, ...same.details };
    same.known = Math.max(same.known, g.known); same.keys.push(...g.keys); same.on.push(...g.on);
  }
  else games.set(words(title) + g.year, g);
}
if (games.size < 150_000) throw Error(`Only ${games.size} games came back, so the list was left as it was`);

const sorted = [...games.values()].sort((a, b) => b.known - a.known || (a.title < b.title ? -1 : 1));
const lines = sorted.map(g => {
  const keys = [...new Set(g.keys.flatMap(spellings))].filter(Boolean);
  return [`/ ${keys.join(' / ')} /`, g.id, g.title, g.year, [...new Set(g.on)].sort().join('|'), g.art, g.wiki, g.known].join('\t');
});
mkdirSync(new URL('../data-files/', import.meta.url), { recursive: true });
const packed = gzipSync(lines.join('\n'), { level: 9 });
writeFileSync(new URL('../data-files/games.tsv.gz', import.meta.url), packed);
const details = packDetails(sorted.map(g => g.details));
writeFileSync(new URL('../data-files/details.bin', import.meta.url), details);
const count = test => sorted.filter(test).length;
console.log(`${lines.length} games, ${((packed.length + details.length) / 1e6).toFixed(1)} MB. Posters: ${count(g => g.art)} from Steam; ${count(g => !g.art && g.wiki)} more have a Wikipedia article.`);
console.log(`Descriptions: ${count(g => g.details.about || g.wiki)}. Neither: ${count(g => !g.art && !g.wiki)}.`);
