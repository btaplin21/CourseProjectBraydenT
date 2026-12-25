import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openCatalog, words } from '../catalog.js';

const small = openCatalog([
  '/ the big quest /\tThe Big Quest\t1999\tPC|PS1\t60',
  '/ quest /\tQuest\t2001\tPC\t2',
  '/ pokemon red /\tPokémon Red\t1996\tGame Boy\t50',
  '/ quest ii / quest 2 /\tQuest II\t\t\t0',
].join('\n'));
const found = (search, q) => search(q).games.map(g => g.title);

test('typed names ignore accents, case and punctuation', () => {
  assert.equal(words("Assassin's Creed: Pokémon & Co."), 'assassins creed pokemon and co');
  assert.deepEqual(found(small, 'POKÉMON: r'), ['Pokémon Red']);
});

test('matches start at a word, need every word, and read each line whole', () => {
  assert.deepEqual(found(small, 'uest'), []);
  assert.deepEqual(found(small, 'quest big'), ['The Big Quest']);
  assert.deepEqual(small('quest 2'), { total: 1, games: [{ title: 'Quest II', year: null, platforms: [] }] });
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
  assert.ok(real('elden ring').games[0].platforms.includes('PS5'));
});

test('every match can be reached a page at a time', () => {
  const real = openCatalog(), all = [], { total } = real('zelda');
  assert.ok(total > 40);
  for (let page; (page = real('zelda', all.length).games).length;) all.push(...page);
  assert.equal(all.length, total);
  assert.equal(new Set(all.map(g => g.title + g.year)).size, total);
});
