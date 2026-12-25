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

  /** Every line whose names contain all of `tokens`, each a space and the start of a word. */
  function* find([first, ...rest]) {
    for (let at = 0; (at = text.indexOf(first, at)) !== -1;) {
      const start = text.lastIndexOf('\n', at) + 1;
      const end = text.indexOf('\n', at);
      const line = text.slice(start, end === -1 ? undefined : end);
      const names = line.slice(0, line.indexOf('\t'));
      if (at - start < names.length && rest.every(r => names.includes(r))) yield [line, names];
      at = end === -1 ? text.length : end;
    }
  }

  /** One page of matches, best first, and how many there are in all. */
  return function search(query, from = 0, size = 40) {
    const q = words(query);
    if (q.length < 2) return { total: 0, games: [] };
    const tokens = q.split(' ').map(t => ' ' + t).sort((a, b) => b.length - a.length);
    const whole = `/ ${q} /`, opening = `/ ${q}`;
    const hits = [];
    for (const [line, names] of find(tokens)) {
      const match = names.includes(whole) ? 3 : names.includes(opening) ? 1.5 : 0;
      hits.push({ line, score: match + Math.log2(1 + +line.slice(line.lastIndexOf('\t') + 1)) });
    }
    hits.sort((a, b) => b.score - a.score);
    return {
      total: hits.length,
      games: hits.slice(from, from + size).map(({ line }) => {
        const [, title, year, platforms] = line.split('\t');
        return { title, year: +year || null, platforms: platforms ? platforms.split('|') : [] };
      }),
    };
  };
}
