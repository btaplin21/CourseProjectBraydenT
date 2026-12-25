import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

const file = new URL('./data-files/games.tsv.gz', import.meta.url);

/** Lowercase words with no accents or punctuation, so "Pokémon: Red" and "pokemon red" match. */
export const words = s => s.normalize('NFKD').replace(/\p{M}|['’`]/gu, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The file has one game per line, most widely known first: names, title, year, platforms, score.
 * "names" is every way to type the title, as in "/ grand theft auto v / gta 5 /". It is kept as two
 * strings rather than 170,000 objects, which holds the server's memory down.
 */
export function openCatalog(source = gunzipSync(readFileSync(file)).toString('utf8')) {
  const text = '\n' + source;

  /** Up to `max` games whose names contain a match for `needle` and every one of `rest`. */
  function* find(needle, rest, max) {
    for (let at = 0, n = 0; n < max && (at = text.indexOf(needle, at)) !== -1;) {
      const start = text.lastIndexOf('\n', at) + 1;
      const end = text.indexOf('\n', at);
      const line = text.slice(start, end === -1 ? undefined : end);
      const names = line.slice(0, line.indexOf('\t'));
      if (at - start < names.length && rest.every(r => names.includes(r))) { n++; yield line; }
      at = end === -1 ? text.length : end;
    }
  }

  return function search(query, max = 8) {
    const q = words(query);
    if (q.length < 2) return [];
    const tokens = q.split(' ').map(t => ' ' + t).sort((a, b) => b.length - a.length);
    const lines = new Set([
      ...find(`/ ${q} /`, [], max),
      ...find(`/ ${q}`, [], max * 3),
      ...find(tokens[0], tokens.slice(1), max * 5),
    ]);
    return [...lines].map(line => {
      const [names, title, year, platforms, known] = line.split('\t');
      const match = names.includes(`/ ${q} /`) ? 3 : names.includes(`/ ${q}`) ? 1.5 : 0;
      return { title, year: +year || null, platforms: platforms ? platforms.split('|') : [], score: match + Math.log2(1 + +known) };
    }).sort((a, b) => b.score - a.score).slice(0, max).map(({ score, ...game }) => game);
  };
}
