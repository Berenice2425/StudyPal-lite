import Dexie, { type Table } from 'dexie';
import { createEmptyCard, type Card as FsrsCard, type Grade } from 'ts-fsrs';

export interface LocalDeck {
  id: string;
  title: string;
  courseCode: string;
  university: string;
  level?: string;
  semester: string;
  markdownNotes: string;
  examDate?: string; // ISO date string for Cram Mode countdown
  sourceType: 'pdf' | 'notes' | 'audio' | 'hub_import' | 'starter';
  cachedHit?: boolean;
  generatedOfflineFallback?: boolean;
  aiFallbackReason?: string;
  syncedDeckId?: string;
  publishedHubDeckId?: string;
  forkedFromId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface LocalCard {
  id: string;
  deckId: string;
  front: string;
  back: string;
  sourcePage: number;
  sourceReference?: string;
  difficultyTag: 'foundational' | 'conceptual' | 'application';
  fsrsCard: FsrsCard;
  createdAt: string;
}

export interface LocalQuizQuestion {
  id: string;
  deckId: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  sourcePage: number;
  sourceReference?: string;
  lastAttemptCorrect?: boolean;
  attemptCount: number;
}

export interface LocalReviewLog {
  id: string;
  cardId: string;
  deckId: string;
  rating: Grade;
  mode: 'semester' | 'cram';
  reviewedAt: string;
}

class StudyPalDatabase extends Dexie {
  decks!: Table<LocalDeck, string>;
  cards!: Table<LocalCard, string>;
  quizzes!: Table<LocalQuizQuestion, string>;
  reviewLogs!: Table<LocalReviewLog, string>;

  constructor() {
    super('studypal_local_v1');
    this.version(1).stores({
      decks: 'id, courseCode, updatedAt',
      cards: 'id, deckId',
      quizzes: 'id, deckId',
      reviewLogs: 'id, cardId, deckId, reviewedAt',
    });
  }
}

export const localDb = new StudyPalDatabase();

export function reviveFsrsCard(raw: FsrsCard): FsrsCard {
  return {
    ...raw,
    due: new Date(raw.due),
    last_review: raw.last_review ? new Date(raw.last_review) : undefined,
  };
}

let seedPromise: Promise<void> | null = null;
const GNS_STARTER_FLAG = 'studypal_gns101_seeded_v1';
const LEGACY_STARTER_IDS = ['starter-bio-101', 'starter-csc-201'];

export async function ensureStarterDecks(): Promise<void> {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    // Clean up legacy BIO-101 / CSC-201 dummy starter decks if still present locally
    const legacyDecks = await localDb.decks.bulkGet(LEGACY_STARTER_IDS);
    const idsToDelete = legacyDecks
      .filter((d): d is LocalDeck => Boolean(d && d.sourceType === 'starter'))
      .map((d) => d.id);

    if (idsToDelete.length > 0) {
      await localDb.transaction(
        'rw',
        localDb.decks,
        localDb.cards,
        localDb.quizzes,
        localDb.reviewLogs,
        async () => {
          for (const id of idsToDelete) {
            await localDb.decks.delete(id);
            await localDb.cards.where('deckId').equals(id).delete();
            await localDb.quizzes.where('deckId').equals(id).delete();
            await localDb.reviewLogs.where('deckId').equals(id).delete();
          }
        }
      );
    }

    const gnsDeckId = 'starter-gns-101';
    const existingGns = await localDb.decks.get(gnsDeckId);
    const totalDecks = await localDb.decks.count();
    let alreadySeededOnce = false;
    try {
      alreadySeededOnce = localStorage.getItem(GNS_STARTER_FLAG) === 'true';
    } catch {
      alreadySeededOnce = false;
    }

    // Seed GNS 101 if library is empty or if legacy starter decks were just replaced
    if (existingGns || (totalDecks > 0 && alreadySeededOnce)) {
      return;
    }
    if (totalDecks > 0 && idsToDelete.length === 0) {
      return;
    }

    const now = new Date();
    const examTarget = new Date(now.getTime() + 18 * 24 * 60 * 60 * 1000).toISOString();

    await localDb.decks.add({
      id: gnsDeckId,
      title: 'GNS 101: Use of English & Study Skills',
      courseCode: 'GNS 101',
      university: 'Other / General',
      level: '100 Level',
      semester: 'First Semester',
      examDate: examTarget,
      sourceType: 'starter',
      markdownNotes: `# GNS 101: Use of English & Study Skills

## 1. Effective Note-Taking Systems
- **Cornell Note-Taking Method:** Divide each page into three sections—a wide right-hand **Notes** column for lecture ideas, a narrow left-hand **Cue** column for keywords and test questions, and a bottom **Summary** box written in your own words after class.
- **Outline Method:** Organizes concepts hierarchically using Roman numerals, letters, and bullet indentations so main points and sub-details stand out clearly.
- **Mind Mapping:** Connects a central topic radially to sub-branches, ideal for seeing relationships across theories or literary themes.
- **Active Paraphrasing:** Capture core ideas, definitions, and examples in your own words rather than copying slides word-for-word.

## 2. Reading Comprehension & the SQ3R Strategy
- **SQ3R Method:** **Survey** headings and summaries first, turn headings into **Questions**, **Read** actively for answers, **Recite** key points from memory without looking, and **Review** regularly using spaced recall.
- **Skimming vs. Scanning:**
  - *Skimming* means reading quickly across headings, topic sentences, and summaries to grasp the **general gist** or central argument.
  - *Scanning* means moving your eyes rapidly down a page to locate a **specific fact**, date, formula, or name.
- **Context Clues & Inference:** Determine unfamiliar vocabulary from surrounding contrast, definition, or example clues, and distinguish explicitly stated facts from implied author attitudes.

## 3. Academic Essay Structure & Mechanics
- **Introduction & Thesis Statement:** Open with context or a brief hook and end the opening paragraph with a clear, arguable **thesis statement** that states your main claim and previews your key points.
- **Body Paragraphs & Topic Sentences:** Every body paragraph should focus on one unified idea introduced by a **topic sentence**, supported by evidence/examples, and explained with analysis (**PEEL**: Point, Evidence, Explanation, Link).
- **Coherence & Transitions:** Use transition markers smoothly—*furthermore / moreover* (addition), *however / in contrast* (contrast), *consequently / therefore* (cause and effect)—to connect paragraphs logically.
- **Conclusion & Proofreading:** Restate your thesis in fresh words, synthesize your main points without introducing new arguments, and proofread for subject-verb agreement, tense consistency, and punctuation.`,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });

    const gnsCards: LocalCard[] = [
      {
        id: 'gns101-c1',
        deckId: gnsDeckId,
        front: 'What are the three sections of a Cornell Note-Taking page, and how is each used?',
        back: '1) Notes column (right): main lecture ideas during class; 2) Cue column (left): keywords & self-test questions; 3) Summary box (bottom): a concise 2–3 sentence synthesis in your own words.',
        sourcePage: 1,
        sourceReference: 'Section 1 · Note-Taking',
        difficultyTag: 'foundational',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'gns101-c2',
        deckId: gnsDeckId,
        front: 'What does each letter in the SQ3R reading strategy stand for?',
        back: 'Survey, Question, Read, Recite, and Review—a five-step method designed to turn passive reading into active comprehension and long-term recall.',
        sourcePage: 2,
        sourceReference: 'Section 2 · Comprehension',
        difficultyTag: 'foundational',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'gns101-c3',
        deckId: gnsDeckId,
        front: 'How does skimming differ from scanning when reading academic texts?',
        back: 'Skimming reads quickly through headings and topic sentences to get the general gist, while scanning searches rapidly for a specific piece of information such as a date, name, or statistic.',
        sourcePage: 2,
        sourceReference: 'Section 2 · Reading Speed',
        difficultyTag: 'conceptual',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'gns101-c4',
        deckId: gnsDeckId,
        front: 'What is a topic sentence, and what role does it play in paragraph unity?',
        back: 'A topic sentence states the single controlling idea of a paragraph (usually first). Every other sentence in that paragraph must support, illustrate, or explain that idea.',
        sourcePage: 3,
        sourceReference: 'Section 3 · Paragraphs',
        difficultyTag: 'foundational',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'gns101-c5',
        deckId: gnsDeckId,
        front: 'What makes a strong thesis statement in an academic essay?',
        back: 'It appears at the end of the introduction, makes a specific, arguable claim (not just a fact), and outlines the main line of reasoning the body paragraphs will develop.',
        sourcePage: 3,
        sourceReference: 'Section 3 · Essay Structure',
        difficultyTag: 'conceptual',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'gns101-c6',
        deckId: gnsDeckId,
        front: 'What does the PEEL structure stand for when writing body paragraphs?',
        back: 'Point (topic sentence), Evidence (facts, quotes, or examples), Explanation (analysis linking evidence to your thesis), and Link (transition to the next paragraph).',
        sourcePage: 3,
        sourceReference: 'Section 3 · Body Paragraphs',
        difficultyTag: 'application',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'gns101-c7',
        deckId: gnsDeckId,
        front: 'Give two transition words each for showing contrast and cause-and-effect in an essay.',
        back: 'Contrast: "however", "nevertheless", "on the other hand". Cause-and-effect: "consequently", "therefore", "as a result".',
        sourcePage: 4,
        sourceReference: 'Section 3 · Coherence',
        difficultyTag: 'application',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'gns101-c8',
        deckId: gnsDeckId,
        front: 'Why should an essay conclusion avoid introducing brand-new arguments?',
        back: 'The conclusion’s purpose is to synthesize the evidence already presented and restate the thesis in fresh words; new claims belong in a body paragraph where they can be supported.',
        sourcePage: 4,
        sourceReference: 'Section 3 · Conclusions',
        difficultyTag: 'conceptual',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
    ];

    await localDb.cards.bulkAdd(gnsCards);

    await localDb.quizzes.bulkAdd([
      {
        id: 'gns101-q1',
        deckId: gnsDeckId,
        question: 'Which reading technique is best when you only need to locate a specific year or author name in a chapter?',
        options: ['Skimming', 'Scanning', 'Reciting', 'Outlining'],
        correctIndex: 1,
        explanation: 'Scanning moves quickly down the text to pinpoint a specific fact, name, or number without reading every word.',
        sourcePage: 2,
        sourceReference: 'Section 2 · Comprehension',
        attemptCount: 0,
      },
      {
        id: 'gns101-q2',
        deckId: gnsDeckId,
        question: 'In the Cornell Note-Taking Method, what belongs in the narrow left-hand Cue column?',
        options: [
          'Full verbatim sentences from the lecturer',
          'Keywords and self-test questions for active review',
          'Bibliography citations only',
          'Unrelated rough sketches',
        ],
        correctIndex: 1,
        explanation: 'The Cue column holds keywords and questions you cover up during review to test your recall of the Notes column.',
        sourcePage: 1,
        sourceReference: 'Section 1 · Note-Taking',
        attemptCount: 0,
      },
      {
        id: 'gns101-q3',
        deckId: gnsDeckId,
        question: 'Which part of a standard academic essay presents the controlling claim of the entire paper?',
        options: ['Topic sentence of paragraph 3', 'Thesis statement', 'Summary box', 'Transition marker'],
        correctIndex: 1,
        explanation: 'The thesis statement (at the end of the introduction) anchors the essay’s central argument.',
        sourcePage: 3,
        sourceReference: 'Section 3 · Essay Structure',
        attemptCount: 0,
      },
      {
        id: 'gns101-q4',
        deckId: gnsDeckId,
        question: 'In the SQ3R strategy, what happens during the "Recite" step?',
        options: [
          'Previewing chapter headings before reading',
          'Explaining the section’s main points aloud or in writing from memory',
          'Highlighting every sentence in yellow',
          'Copying the glossary verbatim',
        ],
        correctIndex: 1,
        explanation: 'Reciting checks genuine comprehension immediately after reading by forcing active retrieval from memory.',
        sourcePage: 2,
        sourceReference: 'Section 2 · SQ3R Strategy',
        attemptCount: 0,
      },
    ]);

    try {
      localStorage.setItem(GNS_STARTER_FLAG, 'true');
    } catch {
      // Ignore storage errors
    }
  })();
  return seedPromise;
}

