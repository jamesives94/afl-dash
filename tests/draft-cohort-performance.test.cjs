const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
let source = fs.readFileSync(require.resolve('../src/DraftProspectProfileDashboard.tsx'), 'utf8');
source = source.replaceAll('(import.meta as any)', '({ env: {} } as any)');
source += '\nexport { percentileFromCohort, scaledScoreFromCohort, championGamesForPlayer };';
const js = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const context = { exports: {}, require: () => ({}) };
vm.runInNewContext(js, context);
const { percentileFromCohort, scaledScoreFromCohort, championGamesForPlayer } = context.exports;

test('prepared distributions preserve inclusive percentiles and min/max scores', () => {
  for (const values of [[], [4, 4], [NaN, Infinity], [9, -3, 4, 4, NaN, Infinity, -Infinity, 0],
    Array.from({ length: 12367 }, (_, i) => (i * 7919) % 101)]) {
    const before = [...values];
    const valid = values.filter(Number.isFinite);
    for (const value of [-Infinity, -10, -3, 0, 4, 4.5, 9, 100, Infinity, NaN]) {
      const expected = valid.length ? Math.round(valid.filter(x => x <= value).length / valid.length * 100) : null;
      assert.equal(percentileFromCohort(value, values), expected);
      if (Number.isFinite(value)) {
        const lo = Math.min(...valid), hi = Math.max(...valid);
        const score = !valid.length ? null : lo === hi ? 50 : ((value - lo) / (hi - lo)) * 100;
        assert.equal(scaledScoreFromCohort(value, values), score);
      }
    }
    assert.deepEqual(values, before);
  }
  assert.equal(scaledScoreFromCohort(null, [1, 2]), null);
});

test('game index preserves player/season matching, duplicates, order and release isolation', () => {
  const games = [
    { playerId: '1', season: 2025, matchId: 'a' },
    { playerId: 1, season: '2026', matchId: 'b' },
    { playerId: '2', season: 2026, matchId: 'c' },
    { playerId: '1', season: 2026, matchId: 'b' },
    { playerId: '1', season: 'bad', matchId: 'd' },
  ];
  const payload = { games };
  const player = { playerId: '1', latestSeason: 2026 };
  for (const season of ['2025', '2026', '2027', 'bad', '__ALL__']) {
    const expected = games.filter(g => String(g.playerId) === player.playerId && Number(g.season) === (season === '__ALL__' ? player.latestSeason : Number(season)));
    assert.deepEqual(Array.from(championGamesForPlayer(payload, player, season)), expected);
  }
  assert.deepEqual(Array.from(championGamesForPlayer({ games: [] }, player, '2026')), []);
  assert.deepEqual(Array.from(championGamesForPlayer(null, player, '2026')), []);
  assert.deepEqual(Array.from(championGamesForPlayer(payload, { playerId: 'missing' }, '__ALL__')), []);
});
