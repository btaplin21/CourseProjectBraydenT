import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openCatalog, packDetails, words } from '../catalog.js';

const at = join(mkdtempSync(join(tmpdir(), 'game-log-')), 'details.bin');
writeFileSync(at, packDetails([{ about: 'Big.' }, {}, {}, { by: ['Us'] }]));
const small = openCatalog([
  '/ the big quest /\tQ1\tThe Big Quest\t1999\tPC|PS1\t620/a b.jpg\tThe Big Quest (game)\t60',
  '/ quest /\tQ22\tQuest\t2001\tPC\t\t\t2',
  '/ quest /\tQ23\tQuest\t1985\tNES\t\t\t1',
  '/ quest ii / quest 2 /\tQ4\tQuest II\t\t\t\t\t0',
  '/ pokemon red /\tQ5\tPokémon Red\t1996\tGame Boy\t\t\t0',
].join('\n'), at);
const found = (catalog, q) => catalog.search(q).games.map(g => g.title);

test('typed names ignore accents, case and punctuation', () => {
  assert.equal(words("Assassin's Creed: Pokémon & Co."), 'assassins creed pokemon and co');
  assert.deepEqual(found(small, 'POKÉMON: r'), ['Pokémon Red']);
});

test('matches start at a word, need every word, and read each line whole', () => {
  assert.deepEqual(found(small, 'uest'), []);
  assert.deepEqual(found(small, 'quest big'), ['The Big Quest']);
  assert.deepEqual(small.search('quest 2'), { total: 1, games: [{ id: 'Q4', title: 'Quest II', year: null, platforms: [], art: '', wiki: '' }] });
  assert.deepEqual(found(small, 'game boy'), [], 'platforms are not names');
  assert.deepEqual(found(small, '1999'), []);
  assert.deepEqual(found(small, 'q'), []);
  assert.deepEqual(found(small, '/\t\n'), []);
});

test('the real list finds games by title, nickname and number', () => {
  const real = openCatalog();
  for (const [q, title] of [
    ['gta 5', 'Grand Theft Auto V'], ['final fantasy 7', 'Final Fantasy VII'], ['pacman', 'Pac-Man'],
    ['mario kart 8 d', 'Mario Kart 8 Deluxe'], ['zelda breath', 'The Legend of Zelda: Breath of the Wild'], ['chrono tr', 'Chrono Trigger'],
  ]) assert.equal(found(real, q)[0], title, q);
  assert.ok(real.search('elden ring').games[0].platforms.includes('PS5'));
});

test('every match can be reached a page at a time', () => {
  const real = openCatalog(), all = [], { total } = real.search('zelda');
  assert.ok(total > 40);
  for (let page; (page = real.search('zelda', all.length).games).length;) all.push(...page);
  assert.equal(all.length, total);
  assert.equal(new Set(all.map(g => g.title + g.year)).size, total);
});

test('a game’s poster and details are found by its id', () => {
  assert.deepEqual(small.look('Q1'), { art: '620/a b.jpg', wiki: 'The Big Quest (game)' });
  assert.equal(small.info('Q1').about, 'Big.');
  assert.deepEqual(small.info('Q4').by, ['Us']);
  assert.equal(small.info('Q2'), undefined);
  assert.deepEqual(small.look(''), { art: '', wiki: '' });
  const real = openCatalog(), last = real.search('zelda', 64).games[0];
  assert.equal(real.info(last.id).title, last.title);
  assert.match(real.info(real.search('portal 2').games[0].id).by.join(), /Valve/);
});

test('a typed name is matched whole, on the right platform', () => {
  assert.equal(small.match('QUEST', 'NES'), 'Q23');
  assert.equal(small.match('Quest', 'Mars'), 'Q22');
  assert.equal(small.match('Big Quest', 'PC'), '');
  assert.equal(small.match('?!', ''), '');
});
