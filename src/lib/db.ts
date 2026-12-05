import Dexie, { type Table } from 'dexie';
import { createEmptyCard, type Card as FsrsCard, type Grade } from 'ts-fsrs';

export interface LocalDeck {
  id: string;
  title: string;
  courseCode: string;
  university: string;
  semester: string;
  markdownNotes: string;
  examDate?: string; // ISO date string for Cram Mode countdown
  sourceType: 'pdf' | 'notes' | 'audio' | 'hub_import' | 'starter';
  cachedHit?: boolean;
  generatedOfflineFallback?: boolean;
  aiFallbackReason?: string;
  syncedDeckId?: string;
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

export async function ensureStarterDecks(): Promise<void> {
  if (seedPromise) return seedPromise;
  seedPromise = (async () => {
    const count = await localDb.decks.count();
    if (count > 0) return;

    const now = new Date();
    const soonExam = new Date(now.getTime() + 42 * 60 * 60 * 1000).toISOString(); // 42h away to demonstrate Cram Mode readiness
    const laterExam = new Date(now.getTime() + 18 * 24 * 60 * 60 * 1000).toISOString();

    const bioDeckId = 'starter-bio-101';
    const cscDeckId = 'starter-csc-201';

    await localDb.decks.bulkAdd([
      {
        id: bioDeckId,
        title: 'Cellular Respiration & ATP Synthesis',
        courseCode: 'BIO-101',
        university: 'Open Campus',
        semester: 'Fall 2026',
        examDate: soonExam,
        sourceType: 'starter',
        markdownNotes: `# Cellular Respiration & ATP Synthesis\n\n## 1. Glycolysis (Cytosol)\n- **Net Yield:** 2 ATP (substrate-level phosphorylation), 2 NADH, and 2 Pyruvate per glucose.\n- **NAD+ Electron Carrier (Slide 14):** NAD+ accepts 2 electrons and a proton to become NADH, shuttling high-energy reducing power to the inner mitochondrial membrane.\n- **Rate-Limiting Enzyme:** Phosphofructokinase-1 (PFK-1), inhibited by high ATP and citrate.\n\n## 2. The Krebs (Citric Acid) Cycle (Mitochondrial Matrix)\n- **Location (Slide 19):** Pyruvate enters the mitochondrial matrix and is oxidized to Acetyl-CoA by pyruvate dehydrogenase.\n- **Per Glucose Output:** 6 NADH, 2 FADH2, 2 GTP (ATP), and 4 CO2.\n\n## 3. Oxidative Phosphorylation\n- **Proton-Motive Force (Slide 24):** Complexes I, III, and IV pump H+ into the intermembrane space.\n- **ATP Synthase:** Uses the electrochemical H+ gradient (chemiosmosis) to phosphorylate ADP into ~30-32 ATP total.`,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
      {
        id: cscDeckId,
        title: "Graph Traversal & Dijkstra's Algorithm",
        courseCode: 'CSC-201',
        university: 'Open Campus',
        semester: 'Fall 2026',
        examDate: laterExam,
        sourceType: 'starter',
        markdownNotes: `# Graph Traversal & Shortest Paths\n\n## 1. Breadth-First Search (BFS)\n- Uses a **FIFO queue** to explore vertices layer by layer in $O(V + E)$ time.\n- Guarantees shortest path in **unweighted** graphs (Slide 8).\n\n## 2. Depth-First Search (DFS)\n- Uses recursion or an explicit stack ($O(V + E)$).\n- Essential for **topological sorting** on DAGs and detecting strongly connected components (Slide 13).\n\n## 3. Dijkstra's Algorithm\n- **Invariant (Slide 21):** Greedily relaxes outgoing edges from the settled vertex with minimum tentative distance via a min-priority queue.\n- **Complexity:** $O((V + E) \\log V)$ with a binary heap.\n- **Limitation:** Fails on graphs with **negative edge weights**; use Bellman-Ford ($O(VE)$) instead.`,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      },
    ]);

    const bioCards: LocalCard[] = [
      {
        id: 'bio-c1',
        deckId: bioDeckId,
        front: 'What is the primary role of NAD+ during glycolysis?',
        back: 'It acts as an electron carrier, accepting two electrons and one proton to become NADH for the electron transport chain.',
        sourcePage: 14,
        difficultyTag: 'conceptual',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'bio-c2',
        deckId: bioDeckId,
        front: 'Which enzyme catalyzes the primary committed, rate-limiting step of glycolysis?',
        back: 'Phosphofructokinase-1 (PFK-1), which converts fructose-6-phosphate to fructose-1,6-bisphosphate and is allosterically inhibited by high ATP and citrate.',
        sourcePage: 15,
        difficultyTag: 'foundational',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'bio-c3',
        deckId: bioDeckId,
        front: 'Where does the Krebs cycle occur in eukaryotic cells, and what enters it?',
        back: 'In the mitochondrial matrix. Acetyl-CoA (formed by pyruvate oxidation) condenses with oxaloacetate to form citrate.',
        sourcePage: 19,
        difficultyTag: 'foundational',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'bio-c4',
        deckId: bioDeckId,
        front: 'How would a protonophore (uncoupler) that makes the inner mitochondrial membrane leaky to H+ affect O2 consumption and ATP synthesis?',
        back: 'ATP synthesis drops sharply because the proton gradient collapses, while O2 consumption and NADH oxidation accelerate as the electron transport chain runs uninhibited.',
        sourcePage: 24,
        difficultyTag: 'application',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
    ];

    const cscCards: LocalCard[] = [
      {
        id: 'csc-c1',
        deckId: cscDeckId,
        front: 'Why does Dijkstra’s algorithm fail when a graph contains negative edge weights?',
        back: 'Dijkstra assumes that once a vertex is popped from the min-heap, its shortest distance is final. A negative edge downstream can invalidate that greedy invariant.',
        sourcePage: 21,
        difficultyTag: 'conceptual',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'csc-c2',
        deckId: cscDeckId,
        front: 'What is the time complexity of Dijkstra’s algorithm using a binary min-heap?',
        back: 'O((V + E) log V), because each vertex is extracted once (V log V) and each edge triggers at most one decrease-key operation (E log V).',
        sourcePage: 22,
        difficultyTag: 'foundational',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
      {
        id: 'csc-c3',
        deckId: cscDeckId,
        front: 'Which traversal algorithm computes shortest hop counts in an unweighted graph in O(V + E) time?',
        back: 'Breadth-First Search (BFS), using a FIFO queue to visit vertices in non-decreasing order of distance from the source.',
        sourcePage: 8,
        difficultyTag: 'foundational',
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      },
    ];

    await localDb.cards.bulkAdd([...bioCards, ...cscCards]);

    await localDb.quizzes.bulkAdd([
      {
        id: 'bio-q1',
        deckId: bioDeckId,
        question: 'Where does the Krebs cycle occur in eukaryotic cells?',
        options: ['Cytosol', 'Mitochondrial matrix', 'Inner membrane', 'Nucleus'],
        correctIndex: 1,
        explanation: 'Pyruvate enters the mitochondrial matrix where the Krebs cycle takes place (Slide 19).',
        sourcePage: 19,
        attemptCount: 0,
      },
      {
        id: 'bio-q2',
        deckId: bioDeckId,
        question: 'Which molecule serves as the final electron acceptor at Complex IV of the electron transport chain?',
        options: ['NAD+', 'Pyruvate', 'Molecular oxygen (O2)', 'FAD'],
        correctIndex: 2,
        explanation: 'Complex IV transfers electrons to O2, combining with H+ to form water (Slide 24).',
        sourcePage: 24,
        attemptCount: 0,
      },
      {
        id: 'csc-q1',
        deckId: cscDeckId,
        question: 'Which shortest-path algorithm remains correct on graphs with negative edge weights (without negative cycles)?',
        options: ['Breadth-First Search', 'Dijkstra with binary heap', 'Bellman-Ford', 'Kruskal’s algorithm'],
        correctIndex: 2,
        explanation: 'Bellman-Ford relaxes all edges V - 1 times in O(VE), handling negative edge weights safely (Slide 21).',
        sourcePage: 21,
        attemptCount: 0,
      },
    ]);
  })();
  return seedPromise;
}
