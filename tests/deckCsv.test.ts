import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildDeckCsv } from '../src/lib/exportUtils.ts';

test('CSV quotes each field and preserves commas, quotes, line breaks and Unicode', () => {
  const result = buildDeckCsv([
    { front: 'Which, "one"?', back: 'first\r\nsecond', sourcePage: 4, sourceReference: '葡萄酒, "I"\n§3' },
    { front: 'A\nB', back: 'C, "D"', sourcePage: 7 },
  ]);
  assert.equal(
    result,
    'Front,Back,Source Reference\r\n' +
      '"Which, ""one""?","first\r\nsecond","葡萄酒, ""I""\n§3"\r\n' +
      '"A\nB","C, ""D""","Slide 7"\r\n'
  );
});

test('CSV keeps formula-like text in quoted text fields', () => {
  const result = buildDeckCsv([
    { front: '=1+2', back: ' +2', sourceReference: '@notes', sourcePage: 1 },
    { front: '-3', back: '2 - 3', sourceReference: '', sourcePage: 2 },
  ]);
  assert.equal(
    result,
    'Front,Back,Source Reference\r\n"\t=1+2","\t +2","\t@notes"\r\n"\t-3","2 - 3","Slide 2"\r\n'
  );
});

test('CSV for an empty deck contains just the column names', () => {
  assert.equal(buildDeckCsv([]), 'Front,Back,Source Reference\r\n');
});
