import { createEmptyCard } from 'ts-fsrs';
import {
  localDb,
  reviveFsrsCard,
  type LocalCard,
  type LocalDeck,
  type LocalQuizQuestion,
} from './db.ts';

function triggerDownload(filename: string, content: string, mimeType: string) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '') || 'studypal-deck'
  );
}

export function exportDeckAsMarkdown(
  deck: LocalDeck,
  cards: LocalCard[],
  quiz: LocalQuizQuestion[]
) {
  const lines: string[] = [
    '---',
    `title: "${deck.title.replace(/"/g, '\\"')}"`,
    `course: "${deck.courseCode}"`,
    `university: "${deck.university}"`,
    ...(deck.level ? [`level: "${deck.level}"`] : []),
    `semester: "${deck.semester}"`,
    `exported_at: "${new Date().toISOString()}"`,
    '---',
    '',
    deck.markdownNotes.trim(),
    '',
    '## Flashcards',
    '',
    ...cards.flatMap((c, i) => [
      `### Card ${i + 1} (${c.difficultyTag} · ${c.sourceReference || `Slide ${c.sourcePage}`})`,
      `**Q:** ${c.front}`,
      `**A:** ${c.back}`,
      '',
    ]),
  ];

  if (quiz.length > 0) {
    lines.push('## Practice Quiz', '');
    quiz.forEach((q, idx) => {
      lines.push(
        `${idx + 1}. **${q.question}** *(${q.sourceReference || `Slide ${q.sourcePage}`})*`
      );
      q.options.forEach((opt, optIdx) => {
        const marker = optIdx === q.correctIndex ? '[x]' : '[ ]';
        lines.push(`   - ${marker} ${opt}`);
      });
      lines.push(`   - *Explanation:* ${q.explanation}`, '');
    });
  }

  triggerDownload(`${slugify(deck.title)}.md`, lines.join('\n'), 'text/markdown;charset=utf-8');
}

export function buildDeckCsv(
  cards: Pick<LocalCard, 'front' | 'back' | 'sourceReference' | 'sourcePage'>[]
): string {
  const field = (value: string) => {
    // Imported cards can start with formula markers. Keep them as text in Excel.
    const text = /^\s*[=+@\-＝＋＠－]/u.test(value) ? `\t${value}` : value;
    return `"${text.replace(/"/g, '""')}"`;
  };
  const rows = cards.map((card) =>
    [card.front, card.back, card.sourceReference || `Slide ${card.sourcePage}`].map(field).join(',')
  );
  return ['Front,Back,Source Reference', ...rows].join('\r\n') + '\r\n';
}

export function exportDeckAsCsv(deck: LocalDeck, cards: LocalCard[]) {
  triggerDownload(`${slugify(deck.title)}.csv`, '\uFEFF' + buildDeckCsv(cards), 'text/csv;charset=utf-8');
}

export function exportDeckAsAnkiTsv(deck: LocalDeck, cards: LocalCard[]) {
  const sanitize = (str: string) => str.replace(/[\t\r\n]+/g, ' ').trim();
  const rows = cards.map(
    (c) =>
      `${sanitize(c.front)}\t${sanitize(c.back)} (${sanitize(c.sourceReference || `Slide ${c.sourcePage}`)})\t${sanitize(deck.courseCode)} ${c.difficultyTag}`
  );
  const header = '#separator:tab\n#html:false\n#tags column:3\n';
  triggerDownload(
    `${slugify(deck.title)}-anki.txt`,
    header + rows.join('\n'),
    'text/plain;charset=utf-8'
  );
}

export function exportSingleDeckAsJson(
  deck: LocalDeck,
  cards: LocalCard[],
  quizzes: LocalQuizQuestion[]
) {
  const payload = {
    schema: 'studypal-deck-v1',
    license: 'GNU-AGPLv3',
    exportedAt: new Date().toISOString(),
    deck,
    cards,
    quizzes,
  };
  triggerDownload(
    `${slugify(deck.title)}.studypal.json`,
    JSON.stringify(payload, null, 2),
    'application/json;charset=utf-8'
  );
}

export function exportAllDataAsJson(
  decks: LocalDeck[],
  cards: LocalCard[],
  quizzes: LocalQuizQuestion[]
) {
  const payload = {
    schema: 'studypal-export-v2',
    license: 'GNU-AGPLv3',
    exportedAt: new Date().toISOString(),
    decks,
    cards,
    quizzes,
  };
  triggerDownload(
    `studypal-backup-${new Date().toISOString().slice(0, 10)}.json`,
    JSON.stringify(payload, null, 2),
    'application/json;charset=utf-8'
  );
}

export interface ImportedDeckResult {
  importedDeckIds: string[];
  deckCount: number;
  cardCount: number;
  quizCount: number;
}

export async function importStudyPalJsonFile(file: File): Promise<ImportedDeckResult> {
  const rawText = await file.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error("This file couldn't be read—please choose a valid StudyPal Backup File.");
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error("This doesn't look like a valid StudyPal Backup File.");
  }

  const obj = parsed as Record<string, unknown>;
  const rawDecks: Record<string, unknown>[] = Array.isArray(obj.decks)
    ? (obj.decks.filter((d) => d && typeof d === 'object') as Record<string, unknown>[])
    : obj.deck && typeof obj.deck === 'object'
    ? [obj.deck as Record<string, unknown>]
    : typeof obj.title === 'string' && typeof obj.markdownNotes === 'string'
    ? [obj]
    : [];

  if (rawDecks.length === 0) {
    throw new Error('No study decks were found inside this backup file.');
  }

  const rawCards: Record<string, unknown>[] = Array.isArray(obj.cards)
    ? (obj.cards.filter((c) => c && typeof c === 'object') as Record<string, unknown>[])
    : [];

  const rawQuizzes: Record<string, unknown>[] = Array.isArray(obj.quizzes)
    ? (obj.quizzes.filter((q) => q && typeof q === 'object') as Record<string, unknown>[])
    : Array.isArray(obj.quiz)
    ? (obj.quiz.filter((q) => q && typeof q === 'object') as Record<string, unknown>[])
    : [];

  const now = new Date();
  const nowIso = now.toISOString();
  const idMap = new Map<string, string>();
  const decksToSave: LocalDeck[] = [];

  for (let i = 0; i < rawDecks.length; i++) {
    const d = rawDecks[i];
    const oldId = typeof d.id === 'string' ? d.id : `legacy-${i}`;
    const newId = `deck-imp-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`;
    idMap.set(oldId, newId);

    decksToSave.push({
      id: newId,
      title: typeof d.title === 'string' && d.title.trim() ? d.title.trim().slice(0, 140) : 'Imported Study Deck',
      courseCode:
        typeof d.courseCode === 'string' && d.courseCode.trim()
          ? d.courseCode.trim().toUpperCase().slice(0, 24)
          : 'GEN-101',
      university:
        typeof d.university === 'string' && d.university.trim()
          ? d.university.trim().slice(0, 120)
          : 'Other / General',
      level:
        typeof d.level === 'string' && d.level.trim()
          ? d.level.trim().slice(0, 24)
          : undefined,
      semester:
        typeof d.semester === 'string' && d.semester.trim()
          ? d.semester.trim().slice(0, 40)
          : 'First Semester',
      markdownNotes: typeof d.markdownNotes === 'string' ? d.markdownNotes.slice(0, 30000) : '',
      examDate: typeof d.examDate === 'string' ? d.examDate : undefined,
      sourceType: 'notes',
      createdAt: typeof d.createdAt === 'string' ? d.createdAt : nowIso,
      updatedAt: nowIso,
    });
  }

  const fallbackDeckId = decksToSave[0].id;

  const cardsToSave: LocalCard[] = rawCards
    .filter((c) => typeof c.front === 'string' && typeof c.back === 'string')
    .map((c, idx) => {
      const targetDeckId =
        typeof c.deckId === 'string' && idMap.has(c.deckId)
          ? idMap.get(c.deckId)!
          : fallbackDeckId;
      const diff =
        c.difficultyTag === 'foundational' ||
        c.difficultyTag === 'conceptual' ||
        c.difficultyTag === 'application'
          ? c.difficultyTag
          : 'conceptual';
      const fsrsCard =
        c.fsrsCard && typeof c.fsrsCard === 'object'
          ? reviveFsrsCard(c.fsrsCard as LocalCard['fsrsCard'])
          : createEmptyCard(now);

      return {
        id: `${targetDeckId}-c${idx}-${Math.random().toString(36).slice(2, 5)}`,
        deckId: targetDeckId,
        front: String(c.front),
        back: String(c.back),
        sourcePage: typeof c.sourcePage === 'number' && c.sourcePage >= 1 ? Math.round(c.sourcePage) : 1,
        sourceReference: typeof c.sourceReference === 'string' ? c.sourceReference : undefined,
        difficultyTag: diff,
        fsrsCard,
        createdAt: typeof c.createdAt === 'string' ? c.createdAt : nowIso,
      };
    });

  const quizzesToSave: LocalQuizQuestion[] = rawQuizzes
    .filter((q) => typeof q.question === 'string' && Array.isArray(q.options) && q.options.length >= 2)
    .map((q, idx) => {
      const targetDeckId =
        typeof q.deckId === 'string' && idMap.has(q.deckId)
          ? idMap.get(q.deckId)!
          : fallbackDeckId;
      return {
        id: `${targetDeckId}-q${idx}-${Math.random().toString(36).slice(2, 5)}`,
        deckId: targetDeckId,
        question: String(q.question),
        options: (q.options as unknown[]).slice(0, 4).map(String),
        correctIndex:
          typeof q.correctIndex === 'number'
            ? Math.min(3, Math.max(0, Math.round(q.correctIndex)))
            : 0,
        explanation: typeof q.explanation === 'string' ? q.explanation : 'Review lecture notes.',
        sourcePage: typeof q.sourcePage === 'number' && q.sourcePage >= 1 ? Math.round(q.sourcePage) : 1,
        sourceReference: typeof q.sourceReference === 'string' ? q.sourceReference : undefined,
        attemptCount: typeof q.attemptCount === 'number' ? q.attemptCount : 0,
        lastAttemptCorrect:
          typeof q.lastAttemptCorrect === 'boolean' ? q.lastAttemptCorrect : undefined,
      };
    });

  await localDb.transaction('rw', localDb.decks, localDb.cards, localDb.quizzes, async () => {
    await localDb.decks.bulkAdd(decksToSave);
    if (cardsToSave.length > 0) await localDb.cards.bulkAdd(cardsToSave);
    if (quizzesToSave.length > 0) await localDb.quizzes.bulkAdd(quizzesToSave);
  });

  return {
    importedDeckIds: decksToSave.map((d) => d.id),
    deckCount: decksToSave.length,
    cardCount: cardsToSave.length,
    quizCount: quizzesToSave.length,
  };
}
