import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateFallbackStudyKit } from '../src/lib/fallbackStudyEngine.ts';

const kit = (text: string, hint?: string) => generateFallbackStudyKit([{ pageNumber: 1, text }], hint);

test('titles prose notes by their subject, not the first five words', () => {
  assert.equal(kit('Photosynthesis is the process by which green plants convert light energy into chemical energy. It takes place in the chloroplasts.').title, 'Photosynthesis');
  assert.equal(kit('The Calvin cycle occurs in the stroma and fixes carbon dioxide into glucose. The Calvin cycle needs ATP.').title, 'Calvin Cycle');
});

test('falls back to the most repeated term when the first sentence starts with a pronoun', () => {
  assert.equal(kit('It is important to note that inflation reduces purchasing power. Inflation is measured by the CPI. Central banks target inflation.').title, 'Inflation');
});

test('keeps real headings and the student title hint', () => {
  assert.equal(kit('Introduction to Macroeconomics\nGross domestic product measures output.').title, 'Introduction to Macroeconomics');
  assert.equal(kit('Photosynthesis is the process by which plants make food.', 'My Biology Notes').title, 'My Biology Notes');
});

test('works offline: builds flashcards and a quiz without any AI key', () => {
  const k = kit('Photosynthesis is the process by which green plants convert light energy into chemical energy. It takes place in the chloroplasts. Chlorophyll is the green pigment that absorbs light. The light-dependent reactions occur in the thylakoid membranes and produce ATP and NADPH. The Calvin cycle occurs in the stroma and fixes carbon dioxide into glucose. Oxygen is released as a by-product when water is split. Limiting factors restrict the rate when one is in short supply. Stomata are pores on leaves that allow gas exchange.');
  assert.ok(k.flashcards.length >= 5, `expected flashcards, got ${k.flashcards.length}`);
  assert.ok(k.quiz.length >= 1, 'expected quiz questions');
});
