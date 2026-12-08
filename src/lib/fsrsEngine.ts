import { fsrs, Rating, State, type Card as FsrsCard, type Grade, type RecordLog } from 'ts-fsrs';
import { reviveFsrsCard, type LocalCard } from './db.ts';

const scheduler = fsrs({
  enable_fuzz: true,
  enable_short_term: true,
});

export { Rating, State };
export type { Grade, FsrsCard };

export interface RatingPreview {
  grade: Grade;
  label: 'Forgot' | 'Hard' | 'Good' | 'Easy';
  intervalText: string;
  nextDue: Date;
}

export function formatIntervalDelta(now: Date, nextDue: Date): string {
  const diffMs = Math.max(0, nextDue.getTime() - now.getTime());
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 1) return '<1m';
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d`;
  const months = Math.round(days / 30);
  return `${months}mo`;
}

export function previewCardRatings(rawCard: FsrsCard, now = new Date()): RatingPreview[] {
  const card = reviveFsrsCard(rawCard);
  const recordLog: RecordLog = scheduler.repeat(card, now);

  const items: Array<{ grade: Grade; label: RatingPreview['label'] }> = [
    { grade: Rating.Again, label: 'Forgot' },
    { grade: Rating.Hard, label: 'Hard' },
    { grade: Rating.Good, label: 'Good' },
    { grade: Rating.Easy, label: 'Easy' },
  ];

  return items.map(({ grade, label }) => {
    const nextCard = recordLog[grade].card;
    return {
      grade,
      label,
      intervalText: formatIntervalDelta(now, nextCard.due),
      nextDue: nextCard.due,
    };
  });
}

export function applyCardReview(rawCard: FsrsCard, grade: Grade, now = new Date()): FsrsCard {
  const card = reviveFsrsCard(rawCard);
  const recordLog = scheduler.repeat(card, now);
  return recordLog[grade].card;
}

export function getCardRetrievability(rawCard: FsrsCard, now = new Date()): number {
  const card = reviveFsrsCard(rawCard);
  if (card.state === State.New) return 0;
  return scheduler.retrievability(card, now);
}

export function isCardDue(rawCard: FsrsCard, now = new Date()): boolean {
  const card = reviveFsrsCard(rawCard);
  return card.due.getTime() <= now.getTime();
}

export function getHoursUntilExam(examDateIso?: string): number | null {
  if (!examDateIso) return null;
  const target = new Date(examDateIso).getTime();
  if (Number.isNaN(target)) return null;
  return (target - Date.now()) / (1000 * 60 * 60);
}

export function isCramRecommended(examDateIso?: string): boolean {
  const hours = getHoursUntilExam(examDateIso);
  return hours !== null && hours > -12 && hours <= 72;
}

/**
 * Cram Mode Queue: sorts cards by weakest memory stability, highest lapses, and lowest recall probability.
 */
export function buildStudyQueue(
  cards: LocalCard[],
  mode: 'semester' | 'cram',
  now = new Date()
): LocalCard[] {
  if (mode === 'semester') {
    const due = cards.filter((c) => isCardDue(c.fsrsCard, now));
    return due.sort(
      (a, b) => new Date(a.fsrsCard.due).getTime() - new Date(b.fsrsCard.due).getTime()
    );
  }

  // Cram Mode: rapid-fire weak-spot drilling across all cards
  return [...cards].sort((a, b) => {
    const rA = getCardRetrievability(a.fsrsCard, now);
    const rB = getCardRetrievability(b.fsrsCard, now);
    const scoreA = a.fsrsCard.lapses * 2 - a.fsrsCard.stability - rA;
    const scoreB = b.fsrsCard.lapses * 2 - b.fsrsCard.stability - rB;
    return scoreB - scoreA;
  });
}

export type CramSessionRating = 'again' | 'hard';

/**
 * Rapid-fire Cram Drill queue:
 * Excludes cards marked mastered (Good/Easy) during the active drill session and strictly prioritizes
 * cards rated Again (weight 3) > Hard (weight 2) > unrated (weight 1), then weakest FSRS stability.
 */
export function buildCramDrillQueue(
  cards: LocalCard[],
  sessionRatings: Record<string, CramSessionRating>,
  masteredIds: Set<string>,
  recentCardId?: string | null,
  now = new Date()
): LocalCard[] {
  const remaining = cards.filter((c) => !masteredIds.has(c.id));
  const weight = (id: string) => {
    const r = sessionRatings[id];
    if (r === 'again') return 3;
    if (r === 'hard') return 2;
    return 1;
  };

  const sorted = [...remaining].sort((a, b) => {
    const wDiff = weight(b.id) - weight(a.id);
    if (wDiff !== 0) return wDiff;
    const rA = getCardRetrievability(a.fsrsCard, now);
    const rB = getCardRetrievability(b.fsrsCard, now);
    const scoreA = a.fsrsCard.lapses * 2 - a.fsrsCard.stability - rA;
    const scoreB = b.fsrsCard.lapses * 2 - b.fsrsCard.stability - rB;
    return scoreB - scoreA;
  });

  // Avoid showing the exact same card twice in a row when multiple cards remain
  if (sorted.length > 1 && recentCardId && sorted[0]?.id === recentCardId) {
    const first = sorted.shift();
    if (first) {
      const insertAt = Math.min(sorted.length, 2);
      sorted.splice(insertAt, 0, first);
    }
  }

  return sorted;
}

export interface DeckMasteryStats {
  total: number;
  dueNow: number;
  masteredCount: number;
  learningCount: number;
  averageRecallPct: number;
}

export function getDeckMasteryStats(cards: LocalCard[], now = new Date()): DeckMasteryStats {
  if (cards.length === 0) {
    return { total: 0, dueNow: 0, masteredCount: 0, learningCount: 0, averageRecallPct: 0 };
  }
  let dueNow = 0;
  let masteredCount = 0;
  let learningCount = 0;
  let recallSum = 0;

  for (const card of cards) {
    const revived = reviveFsrsCard(card.fsrsCard);
    if (revived.due.getTime() <= now.getTime()) dueNow++;
    if (revived.stability >= 7) {
      masteredCount++;
    } else if (revived.reps > 0) {
      learningCount++;
    }
    recallSum += getCardRetrievability(revived, now);
  }

  return {
    total: cards.length,
    dueNow,
    masteredCount,
    learningCount,
    averageRecallPct: Math.round((recallSum / cards.length) * 100),
  };
}

export function getFsrsStateLabel(rawCard: FsrsCard): string {
  switch (rawCard.state) {
    case State.New:
      return 'New';
    case State.Learning:
      return 'Learning';
    case State.Review:
      return 'Review';
    case State.Relearning:
      return 'Relearning';
    default:
      return 'Scheduled';
  }
}
