// Downloads for build-catalog.js. Finished answers are kept in .catalog-cache/, so a run that stops
// can pick up where it left off. Delete that folder to start afresh.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const AGENT = 'game-log-catalog/1.0';
const cache = name => new URL(`../.catalog-cache/${name}`, import.meta.url);
mkdirSync(cache(''), { recursive: true });
const wait = ms => new Promise(done => setTimeout(done, ms));

/** Fetches text, waiting as long as a busy server asks before trying again. */
async function get(url, options = {}, tries = 40) {
  for (let attempt = 1; ; attempt++) {
    let pause = Math.min(60, 3 * attempt), why;
    try {
      const r = await fetch(url, { ...options, headers: { 'user-agent': AGENT, ...options.headers }, signal: AbortSignal.timeout(100_000) });
      if (r.ok) return await r.text();
      why = 'answered ' + r.status;
      pause = +r.headers.get('retry-after') + 1 || pause;
    } catch (e) { why = e.message; }
    if (attempt === tries) throw Error(`${new URL(url).host} ${why}`);
    await wait(pause * 1000);
  }
}

/** Runs a Wikidata query and returns [item id, value] pairs. */
export async function ask(name, select, where, tail = '') {
  const file = cache(name + '.json');
  if (existsSync(file)) return JSON.parse(readFileSync(file));
  for (let attempt = 1; ; attempt++) {
    const text = await get('https://query.wikidata.org/sparql', {
      method: 'POST',
      headers: { accept: 'text/tab-separated-values', 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ query: `SELECT ${select} WHERE { ${where} } ${tail}` }),
    }, 6);
    if (/\n\tat java|TimeoutException/.test(text)) {
      if (attempt === 4) throw Error(`Wikidata cut the answer to "${name}" short`);
      await wait(5000);
      continue;
    }
    const rows = text.trim().split('\n').slice(1).filter(line => /^<[^>]*\/Q\d+>/.test(line)).map(line => {
      const [id, value = ''] = line.split('\t');
      const plain = value.match(/^"(.*)"(@[\w-]+)?(\^\^.*)?$/)?.[1].replace(/\\(.)/g, (_, c) => 'tnr'.includes(c) ? ' ' : c);
      return [id.match(/Q\d+/)[0], plain ?? value.match(/Q\d+/)?.[0] ?? value];
    });
    writeFileSync(file, JSON.stringify(rows));
    console.log(`${name}: ${rows.length}`);
    return rows;
  }
}

/** Looks up `keys` in batches and returns a Map of key to answer; keys with no answer map to null. */
async function batches(name, keys, size, lanes, look) {
  const file = cache(name + '.jsonl');
  const done = new Map(existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
  const left = keys.filter(k => !done.has(k));
  const total = left.length;
  await Promise.all(Array.from({ length: lanes }, async () => {
    for (let batch; (batch = left.splice(0, size)).length;) {
      const found = await look(batch);
      const rows = batch.map(k => [k, found.get(k) ?? null]);
      appendFileSync(file, rows.map(r => JSON.stringify(r) + '\n').join(''));
      for (const [k, v] of rows) done.set(k, v);
      if (left.length % (size * 50) < size) console.log(`${name}: ${total - left.length} of ${total}`);
    }
  }));
  return done;
}

export const steam = ids => batches('steam-items', ids, 100, 4, async batch => {
  const input = {
    ids: batch.map(id => ({ appid: +id })), context: { language: 'english', country_code: 'US' },
    data_request: { include_assets: true, include_basic_info: true },
  };
  const { response } = JSON.parse(await get('https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=' + encodeURIComponent(JSON.stringify(input))));
  return new Map((response.store_items ?? []).filter(i => i.success === 1).map(i => [String(i.appid), {
    art: i.assets?.library_capsule || i.assets?.header || '',
    // Steam's own labels for adults-only (3) and frequent nudity or sexual content (4).
    adult: (i.content_descriptorids ?? []).some(d => d === 3 || d === 4),
    about: i.basic_info?.short_description ?? '',
    by: (i.basic_info?.developers ?? []).map(d => d.name), from: (i.basic_info?.publishers ?? []).map(p => p.name),
  }]));
});
