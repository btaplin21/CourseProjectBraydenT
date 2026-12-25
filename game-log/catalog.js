import { closeSync, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { deflateRawSync, gunzipSync, inflateRawSync } from 'node:zlib';

const file = name => new URL(`./data-files/${name}`, import.meta.url);
const BLOCK = 64;

/** Lowercase words with no accents or punctuation, so "Pokémon: Red" and "pokemon red" match. */
export const words = s => s.normalize('NFKD').replace(/\p{M}|['’`]/gu, '').toLowerCase()
  .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** Packs one object per game into compressed blocks, followed by where each block ends and the block count. */
export function packDetails(list) {
  const blocks = [], ends = [];
  for (let i = 0, end = 0; i < list.length; i += BLOCK) {
    blocks.push(deflateRawSync(JSON.stringify(list.slice(i, i + BLOCK)), { level: 9 }));
    ends.push(end += blocks.at(-1).length);
  }
  const index = Buffer.alloc(ends.length * 4 + 4);
  [...ends, ends.length].forEach((n, i) => index.writeUInt32LE(n, i * 4));
  return Buffer.concat([...blocks, index]);
}

/** Reads one game's details from that file, leaving the rest on disk. */
function openDetails(path) {
  const fd = openSync(path, 'r'), { size } = fstatSync(fd);
  const read = (from, length) => { const b = Buffer.alloc(length); readSync(fd, b, 0, length, from); return b; };
  const count = read(size - 4, 4).readUInt32LE();
  const ends = read(size - 4 - count * 4, count * 4);
  return {
    get(n) {
      const block = Math.floor(n / BLOCK), start = block ? ends.readUInt32LE(block * 4 - 4) : 0;
      return JSON.parse(inflateRawSync(read(start, ends.readUInt32LE(block * 4) - start)).toString('utf8'))[n % BLOCK];
    },
    close: () => closeSync(fd),
  };
}

/**
 * The list has one game per line, most widely known first: names, id, title, year, platforms, poster,
 * Wikipedia article, score. "names" is every way to type the title, as in "/ grand theft auto v / gta 5 /".
 * It is kept as one string rather than 184,000 objects, which holds the server's memory down.
 */
export function openCatalog(source = gunzipSync(readFileSync(file('games.tsv.gz'))).toString('utf8'), detailsPath = file('details.bin')) {
  const text = '\n' + source;
  const lineAt = start => { const end = text.indexOf('\n', start); return text.slice(start, end === -1 ? undefined : end); };
  const details = openDetails(detailsPath);

  // Where each game's line starts, by the number in its Wikidata id.
  const starts = new Map();
  for (let at = 0, n = 0; at !== -1; at = text.indexOf('\n', at + 1), n++) {
    const id = text.indexOf('\tQ', at) + 2;
    starts.set(+text.slice(id, text.indexOf('\t', id)), [at + 1, n]);
  }
  const place = id => /^Q\d+$/.test(id) ? starts.get(+id.slice(1)) : undefined;

  function read(line) {
    const [, id, title, year, platforms, art, wiki] = line.split('\t');
    return { id, title, year: +year || null, platforms: platforms ? platforms.split('|') : [], art, wiki };
  }

  /** Every line whose names contain all of `tokens`, each a space and the start of a word. */
  function* find([first, ...rest]) {
    for (let at = 0; (at = text.indexOf(first, at)) !== -1;) {
      const start = text.lastIndexOf('\n', at) + 1;
      const line = lineAt(start);
      const names = line.slice(0, line.indexOf('\t'));
      if (at - start < names.length && rest.every(r => names.includes(r))) yield [line, names];
      at = start + line.length;
    }
  }

  return {
    /** One page of matches, best first, and how many there are in all. */
    search(query, from = 0, size = 40) {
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
      return { total: hits.length, games: hits.slice(from, from + size).map(h => read(h.line)) };
    },

    /** The listed game with exactly this name, preferring one that came out on `platform`. */
    match(title, platform) {
      const q = words(title);
      if (!q) return '';
      const same = [...find([`/ ${q} /`])].map(([line]) => read(line));
      return (same.find(g => g.platforms.includes(platform)) ?? same[0])?.id ?? '';
    },

    has: id => place(id) !== undefined,
    /** The poster and article for a game in the list, or blanks. */
    look(id) {
      const at = place(id);
      if (!at) return { art: '', wiki: '' };
      const { art, wiki } = read(lineAt(at[0]));
      return { art, wiki };
    },
    /** Everything the info screen shows, or undefined. */
    info(id) {
      const at = place(id);
      return at && { ...read(lineAt(at[0])), ...details.get(at[1]) };
    },
    close: () => details.close(),
  };
}
