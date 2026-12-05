import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  Cloud,
  Columns2,
  Download,
  Edit3,
  Eye,
  FileJson,
  Flame,
  Globe,
  Info,
  Plus,
  RotateCcw,
  Upload,
  X,
  XCircle,
} from 'lucide-react';
import { createEmptyCard } from 'ts-fsrs';
import { localDb, type LocalCard, type LocalDeck, type LocalQuizQuestion } from '../lib/db.ts';
import {
  applyCardReview,
  buildCramDrillQueue,
  buildStudyQueue,
  getCardRetrievability,
  getDeckMasteryStats,
  getFsrsStateLabel,
  getHoursUntilExam,
  isCramRecommended,
  previewCardRatings,
  Rating,
  type CramSessionRating,
  type Grade,
} from '../lib/fsrsEngine.ts';
import {
  exportDeckAsAnkiTsv,
  exportDeckAsMarkdown,
  exportSingleDeckAsJson,
  importStudyPalJsonFile,
} from '../lib/exportUtils.ts';
import { publishDeckToCourseHub, syncDeckToCloud } from '../lib/firebase.ts';
import { toFriendlyError } from '../lib/friendlyErrors.ts';
import { InlineFormattedText, MarkdownRenderer } from './MarkdownRenderer.tsx';

interface StudyWorkspaceProps {
  deck: LocalDeck;
  cards: LocalCard[];
  quizzes: LocalQuizQuestion[];
  user: User | null;
  userUniversity: string;
  userDepartment: string;
  onBack: () => void;
  onRefresh: () => Promise<void>;
  onRequestSignIn: () => void;
  onOpenSettings?: () => void;
  onImportedDeck: (deckId: string) => Promise<void>;
}

type StudyTab = 'flashcards' | 'notes' | 'quiz' | 'export';
type NotesViewMode = 'preview' | 'split' | 'editor';

export function StudyWorkspace({
  deck,
  cards,
  quizzes,
  user,
  userUniversity,
  userDepartment,
  onBack,
  onRefresh,
  onRequestSignIn,
  onOpenSettings,
  onImportedDeck,
}: StudyWorkspaceProps) {
  const recommendedCram = isCramRecommended(deck.examDate);
  const [memoryMode, setMemoryMode] = useState<'semester' | 'cram'>(
    recommendedCram ? 'cram' : 'semester'
  );
  const [activeTab, setActiveTab] = useState<StudyTab>('flashcards');
  const [flipped, setFlipped] = useState(false);

  // Cram drill priority state (<72h Exam Countdown)
  const [cramRatings, setCramRatings] = useState<Record<string, CramSessionRating>>({});
  const [cramMasteredIds, setCramMasteredIds] = useState<Set<string>>(() => new Set());
  const [recentCramCardId, setRecentCramCardId] = useState<string | null>(null);

  // Split-screen Markdown editor state
  const [notesMode, setNotesMode] = useState<NotesViewMode>('preview');
  const [notesDraft, setNotesDraft] = useState(deck.markdownNotes);
  const [savingNotes, setSavingNotes] = useState(false);
  const [notesSavedNotice, setNotesSavedNotice] = useState(false);
  const notesTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Add card form
  const [showAddCard, setShowAddCard] = useState(false);
  const [newFront, setNewFront] = useState('');
  const [newBack, setNewBack] = useState('');
  const [newPage, setNewPage] = useState(1);

  // Quiz state
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, number>>({});

  // Sync / Import / Export state
  const [syncingAction, setSyncingAction] = useState<'cloud' | 'hub' | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [importingJson, setImportingJson] = useState(false);
  const [dismissedFallbackBanner, setDismissedFallbackBanner] = useState(false);
  const jsonImportInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setNotesDraft(deck.markdownNotes);
    setNotesSavedNotice(false);
    setDismissedFallbackBanner(false);
  }, [deck.id, deck.markdownNotes]);

  useEffect(() => {
    // Reset session-scoped quiz & cram drill state when switching decks
    setCramRatings({});
    setCramMasteredIds(new Set());
    setRecentCramCardId(null);
    setSelectedAnswers({});
    setFlipped(false);
  }, [deck.id]);

  const masteryStats = useMemo(() => getDeckMasteryStats(cards), [cards]);

  const semesterQueue = useMemo(() => {
    return buildStudyQueue(cards, 'semester');
  }, [cards]);

  const cramQueue = useMemo(() => {
    return buildCramDrillQueue(cards, cramRatings, cramMasteredIds, recentCramCardId);
  }, [cards, cramRatings, cramMasteredIds, recentCramCardId]);

  const queue = memoryMode === 'semester' ? semesterQueue : cramQueue;
  const activeCard = queue[0];

  const ratingPreviews = useMemo(() => {
    if (!activeCard) return [];
    return previewCardRatings(activeCard.fsrsCard);
  }, [activeCard]);

  const handleRateCard = useCallback(
    async (grade: Grade) => {
      if (!activeCard) return;
      const now = new Date();
      const updatedFsrs = applyCardReview(activeCard.fsrsCard, grade, now);
      await localDb.cards.update(activeCard.id, { fsrsCard: updatedFsrs });
      await localDb.reviewLogs.add({
        id: `log-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        cardId: activeCard.id,
        deckId: deck.id,
        rating: grade,
        mode: memoryMode,
        reviewedAt: now.toISOString(),
      });

      if (memoryMode === 'cram') {
        setRecentCramCardId(activeCard.id);
        if (grade === Rating.Again) {
          setCramRatings((prev) => ({ ...prev, [activeCard.id]: 'again' }));
        } else if (grade === Rating.Hard) {
          setCramRatings((prev) => ({ ...prev, [activeCard.id]: 'hard' }));
        } else {
          // Good or Easy marks the card mastered for this Cram Drill session
          setCramMasteredIds((prev) => {
            const next = new Set(prev);
            next.add(activeCard.id);
            return next;
          });
          setCramRatings((prev) => {
            const next = { ...prev };
            delete next[activeCard.id];
            return next;
          });
        }
      }

      setFlipped(false);
      await onRefresh();
    },
    [activeCard, deck.id, memoryMode, onRefresh]
  );

  // Keyboard shortcuts for active flashcard study
  useEffect(() => {
    if (activeTab !== 'flashcards' || !activeCard || showAddCard) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        setFlipped((f) => !f);
      } else if (flipped && ['1', '2', '3', '4'].includes(e.key)) {
        const idx = Number(e.key) - 1;
        const preview = ratingPreviews[idx];
        if (preview) {
          void handleRateCard(preview.grade);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeTab, activeCard, flipped, ratingPreviews, handleRateCard, showAddCard]);

  const handleExamDateChange = async (dateVal: string) => {
    const iso = dateVal ? new Date(`${dateVal}T09:00:00`).toISOString() : undefined;
    await localDb.decks.update(deck.id, {
      examDate: iso,
      updatedAt: new Date().toISOString(),
    });
    if (iso && isCramRecommended(iso)) {
      setMemoryMode('cram');
    }
    await onRefresh();
  };

  const hoursUntilExam = getHoursUntilExam(deck.examDate);
  const examCountdownActive = memoryMode === 'cram';

  const handleToggleExamCountdown = async () => {
    const turningOn = memoryMode !== 'cram';
    setFlipped(false);
    if (turningOn) {
      setMemoryMode('cram');
      // If exam date is not yet within 72h, set a 48h exam countdown marker locally
      if (!isCramRecommended(deck.examDate)) {
        const fortyEightHoursOut = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString();
        await localDb.decks.update(deck.id, {
          examDate: fortyEightHoursOut,
          updatedAt: new Date().toISOString(),
        });
        await onRefresh();
      }
    } else {
      setMemoryMode('semester');
    }
  };

  const handleRestartCramDrill = () => {
    setCramRatings({});
    setCramMasteredIds(new Set());
    setRecentCramCardId(null);
    setFlipped(false);
  };

  const insertMarkdownSnippet = (before: string, after = '') => {
    const textarea = notesTextareaRef.current;
    if (!textarea) {
      setNotesDraft((prev) => `${prev}${before}${after}`);
      return;
    }
    const start = textarea.selectionStart ?? notesDraft.length;
    const end = textarea.selectionEnd ?? notesDraft.length;
    const selected = notesDraft.slice(start, end);
    const updated =
      notesDraft.slice(0, start) + before + (selected || 'text') + after + notesDraft.slice(end);
    setNotesDraft(updated);
    requestAnimationFrame(() => {
      textarea.focus();
      const cursorStart = start + before.length;
      const cursorEnd = cursorStart + (selected || 'text').length;
      textarea.setSelectionRange(cursorStart, cursorEnd);
    });
  };

  const handleSaveNotes = async () => {
    setSavingNotes(true);
    await localDb.decks.update(deck.id, {
      markdownNotes: notesDraft,
      updatedAt: new Date().toISOString(),
    });
    await onRefresh();
    setSavingNotes(false);
    setNotesSavedNotice(true);
    setTimeout(() => setNotesSavedNotice(false), 2500);
  };

  const handleAddManualCard = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newFront.trim() || !newBack.trim()) return;
    const now = new Date();
    await localDb.cards.add({
      id: `card-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      deckId: deck.id,
      front: newFront.trim(),
      back: newBack.trim(),
      sourcePage: Math.max(1, newPage),
      difficultyTag: 'conceptual',
      fsrsCard: createEmptyCard(now),
      createdAt: now.toISOString(),
    });
    setNewFront('');
    setNewBack('');
    setShowAddCard(false);
    await onRefresh();
  };

  const handleResetAllDue = async () => {
    const now = new Date();
    for (const c of cards) {
      await localDb.cards.update(c.id, {
        fsrsCard: { ...c.fsrsCard, due: now },
      });
    }
    await onRefresh();
  };

  const handleQuizSelect = async (question: LocalQuizQuestion, optionIdx: number) => {
    setSelectedAnswers((prev) => ({ ...prev, [question.id]: optionIdx }));
    await localDb.quizzes.update(question.id, {
      lastAttemptCorrect: optionIdx === question.correctIndex,
      attemptCount: question.attemptCount + 1,
    });
    await onRefresh();
  };

  const handleSyncToCloud = async () => {
    if (!user) {
      onRequestSignIn();
      return;
    }
    setSyncingAction('cloud');
    setSyncMessage(null);
    setSyncError(null);
    try {
      const deckToSync: LocalDeck = {
        ...deck,
        university: deck.university || userUniversity || 'Open Campus',
      };
      const cloudId = await syncDeckToCloud(
        user,
        user.displayName || 'Student',
        deckToSync,
        cards,
        quizzes
      );
      await localDb.decks.update(deck.id, {
        syncedDeckId: cloudId,
        updatedAt: new Date().toISOString(),
      });
      await onRefresh();
      setSyncMessage('Saved privately to your account.');
    } catch (err) {
      setSyncError(toFriendlyError(err, "Couldn't save to your account right now—please sign in and try again."));
    } finally {
      setSyncingAction(null);
    }
  };

  const handlePublishToHub = async () => {
    if (!user) {
      onRequestSignIn();
      return;
    }
    setSyncingAction('hub');
    setSyncMessage(null);
    setSyncError(null);
    try {
      const deckToPublish: LocalDeck = {
        ...deck,
        university: deck.university || userUniversity || 'Open Campus',
      };
      const sharedId = await publishDeckToCourseHub(
        user,
        user.displayName || 'Student',
        userDepartment || 'General Studies',
        deckToPublish,
        cards,
        quizzes
      );
      await localDb.decks.update(deck.id, {
        syncedDeckId: sharedId,
        updatedAt: new Date().toISOString(),
      });
      await onRefresh();
      setSyncMessage(
        `Shared ${deckToPublish.courseCode} deck on Course Hub (${deckToPublish.university}).`
      );
    } catch (err) {
      setSyncError(toFriendlyError(err, "Couldn't share right now—please sign in and try again."));
    } finally {
      setSyncingAction(null);
    }
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportingJson(true);
    setSyncMessage(null);
    setSyncError(null);
    try {
      const res = await importStudyPalJsonFile(file);
      setSyncMessage(
        `Opened ${res.deckCount} deck${res.deckCount > 1 ? 's' : ''} (${res.cardCount} cards, ${res.quizCount} quiz items) in your offline library.`
      );
      if (res.importedDeckIds[0]) {
        await onImportedDeck(res.importedDeckIds[0]);
      }
    } catch (err) {
      setSyncError(toFriendlyError(err, "This file couldn't be read—please try another StudyPal Backup File."));
    } finally {
      setImportingJson(false);
    }
  };

  const quizAnsweredCount = quizzes.filter((q) => selectedAnswers[q.id] !== undefined).length;
  const quizCorrectCount = quizzes.filter(
    (q) => selectedAnswers[q.id] !== undefined && selectedAnswers[q.id] === q.correctIndex
  ).length;
  const quizAccuracyPct =
    quizAnsweredCount > 0 ? Math.round((quizCorrectCount / quizAnsweredCount) * 100) : 0;

  const examDateInputValue = deck.examDate ? deck.examDate.slice(0, 10) : '';
  const hasUnsavedNotes = notesDraft !== deck.markdownNotes;

  return (
    <div className="space-y-6">
      {!dismissedFallbackBanner &&
        (deck.generatedOfflineFallback ||
          deck.aiFallbackReason ||
          deck.markdownNotes.includes('Generated using Offline Study Engine')) && (
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-xl px-4 py-2.5">
            <div className="flex items-start sm:items-center gap-2 min-w-0">
              <Info className="w-4 h-4 text-sky-600 shrink-0 mt-0.5 sm:mt-0" />
              <span className="break-words">
                {deck.aiFallbackReason &&
                deck.aiFallbackReason !== 'No AI key saved' &&
                deck.aiFallbackReason !== 'No Gemini API key saved' &&
                deck.aiFallbackReason !== 'Offline mode enabled'
                  ? `Created with Built-in Study Mode (${toFriendlyError(deck.aiFallbackReason, 'Cloud AI could not be reached right now')})`
                  : 'Created with Built-in Study Mode (Add a free AI key in Settings ⚙️ for deeper summaries)'}
              </span>
            </div>
            <div className="flex items-center gap-2 shrink-0 self-end sm:self-auto">
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  className="px-2.5 py-1 text-[11px] font-semibold text-sky-700 bg-white border border-sky-200 rounded-md hover:bg-sky-100 whitespace-nowrap cursor-pointer"
                >
                  Settings ⚙️
                </button>
              )}
              <button
                type="button"
                onClick={() => setDismissedFallbackBanner(true)}
                aria-label="Dismiss notice"
                className="p-1 text-sky-600 hover:text-sky-900 rounded-md hover:bg-sky-100 cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

      {/* Workspace Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Library
            </button>
            <div className="flex flex-wrap items-baseline gap-3">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900 tracking-tight">
                {deck.title}
              </h1>
              <span className="text-xs font-mono-tabular text-slate-500">
                {deck.courseCode} · {deck.semester} · {cards.length} cards
              </span>
            </div>
          </div>

          {/* Dual-Mode Memory Engine & Exam Countdown <72h Toggle */}
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex items-center gap-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-2.5 min-h-[40px]">
              <Calendar className="w-3.5 h-3.5 text-slate-500" />
              <span>Exam:</span>
              <input
                type="date"
                value={examDateInputValue}
                onChange={(e) => void handleExamDateChange(e.target.value)}
                className="bg-transparent text-slate-900 font-mono-tabular text-xs focus:outline-none"
              />
            </label>

            <button
              type="button"
              role="switch"
              aria-checked={examCountdownActive}
              onClick={() => void handleToggleExamCountdown()}
              className={`inline-flex items-center gap-2 px-3 min-h-[40px] text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                examCountdownActive
                  ? 'bg-amber-600 border-amber-700 text-white'
                  : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              <span>Exam Countdown (&lt;72h)</span>
              {hoursUntilExam !== null && hoursUntilExam <= 72 && hoursUntilExam > -12 && (
                <span className="font-mono-tabular opacity-90">
                  {Math.max(1, Math.round(hoursUntilExam))}h
                </span>
              )}
              <span className="font-mono-tabular text-[11px] opacity-85">
                {examCountdownActive ? 'ON' : 'OFF'}
              </span>
            </button>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setMemoryMode('semester');
                  setFlipped(false);
                }}
                title="Automatically shows cards right before you forget them"
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  memoryMode === 'semester'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Smart Daily Review
              </button>
              <button
                type="button"
                onClick={() => {
                  setMemoryMode('cram');
                  setFlipped(false);
                }}
                title="Fast-paced practice for tests in the next 3 days"
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  memoryMode === 'cram'
                    ? 'bg-amber-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Flame className="w-3.5 h-3.5" />
                Exam Cram Mode
              </button>
            </div>
          </div>
        </div>

        {/* Sub-navigation Tabs */}
        <div className="flex items-center justify-between gap-4 border-t border-slate-100 pt-4">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto">
            {(
              [
                {
                  id: 'flashcards',
                  label: `Flashcards (${queue.length} ${memoryMode === 'semester' ? 'due' : 'in drill'})`,
                },
                { id: 'notes', label: 'Study Guide' },
                { id: 'quiz', label: `Practice Quiz (${quizzes.length})` },
                { id: 'export', label: 'Save & Sync' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'flashcards' && (
            <button
              type="button"
              onClick={() => setShowAddCard((s) => !s)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Card
            </button>
          )}
        </div>
      </div>

      {/* Tab 1: Flashcards (Semester FSRS + Cram Mode <72h) */}
      {activeTab === 'flashcards' && (
        <div className="space-y-5">
          {/* Unboxed Mastery Telemetry Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 px-1 py-2 border-b border-slate-200">
            <div>
              <p className="text-[11px] font-medium text-slate-500">
                {memoryMode === 'cram' ? 'Drill Remaining' : 'Due Now'}
              </p>
              <p className="text-lg font-bold font-mono-tabular text-slate-900">
                {memoryMode === 'cram'
                  ? `${cramQueue.length} / ${cards.length}`
                  : masteryStats.dueNow}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">
                {memoryMode === 'cram' ? 'Drill Mastered' : 'Mastered (≥7d)'}
              </p>
              <p className="text-lg font-bold font-mono-tabular text-emerald-700">
                {memoryMode === 'cram' ? cramMasteredIds.size : masteryStats.masteredCount}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">
                {memoryMode === 'cram' ? 'Priority Weak (Again/Hard)' : 'Learning'}
              </p>
              <p className="text-lg font-bold font-mono-tabular text-amber-700">
                {memoryMode === 'cram'
                  ? Object.keys(cramRatings).length
                  : masteryStats.learningCount}
              </p>
            </div>
            <div>
              <p className="text-[11px] font-medium text-slate-500">Avg Recall</p>
              <p className="text-lg font-bold font-mono-tabular text-slate-900">
                {masteryStats.averageRecallPct}%
              </p>
            </div>
          </div>

          {showAddCard && (
            <form
              onSubmit={(e) => void handleAddManualCard(e)}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">Add Custom Flashcard</h3>
                <button
                  type="button"
                  onClick={() => setShowAddCard(false)}
                  className="text-xs text-slate-500 hover:text-slate-900"
                >
                  Cancel
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Front Prompt
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={newFront}
                    onChange={(e) => setNewFront(e.target.value)}
                    placeholder="What concept or theorem should this card test?"
                    className="w-full p-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Back Answer
                  </label>
                  <textarea
                    rows={3}
                    required
                    value={newBack}
                    onChange={(e) => setNewBack(e.target.value)}
                    placeholder="Precise explanation or formula..."
                    className="w-full p-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-4">
                <label className="inline-flex items-center gap-2 text-xs text-slate-600">
                  Slide / Page #
                  <input
                    type="number"
                    min={1}
                    max={999}
                    value={newPage}
                    onChange={(e) => setNewPage(Number(e.target.value) || 1)}
                    className="w-20 px-2.5 py-1.5 border border-slate-200 rounded-lg font-mono-tabular"
                  />
                </label>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                >
                  Save to Deck
                </button>
              </div>
            </form>
          )}

          {!activeCard ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
              <div className="mx-auto w-10 h-10 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center">
                <CheckCircle2 className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <h2 className="text-lg font-semibold text-slate-900">
                  {memoryMode === 'cram'
                    ? 'Cram Drill complete — every card mastered!'
                    : 'All reviews complete for now'}
                </h2>
                <p className="text-sm text-slate-600 max-w-md mx-auto">
                  {memoryMode === 'cram'
                    ? `You rated all ${cards.length} cards Good or Easy in this quick practice drill.`
                    : `${cards.length} cards are scheduled for smart review. Turn on Exam Countdown (<72h) for fast test prep, or reset dates to review again right now.`}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3">
                {memoryMode === 'cram' ? (
                  <>
                    <button
                      type="button"
                      onClick={handleRestartCramDrill}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-amber-600 rounded-lg hover:bg-amber-700"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Restart Cram Drill
                    </button>
                    <button
                      type="button"
                      onClick={() => setMemoryMode('semester')}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      Switch to Smart Daily Review
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleToggleExamCountdown()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-amber-600 rounded-lg hover:bg-amber-700"
                    >
                      <Flame className="w-3.5 h-3.5" />
                      Start Cram Mode (&lt;72h)
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleResetAllDue()}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Review All Again
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="max-w-3xl mx-auto space-y-4">
              {/* Quiet Status Line */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 px-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-700">
                    {getFsrsStateLabel(activeCard.fsrsCard)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{activeCard.difficultyTag}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular truncate max-w-[200px]">
                    {activeCard.sourceReference || `Slide ${activeCard.sourcePage}`}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    Recall {Math.round(getCardRetrievability(activeCard.fsrsCard) * 100)}%
                  </span>
                  {memoryMode === 'cram' && cramRatings[activeCard.id] && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-amber-700">
                        Priority ({cramRatings[activeCard.id] === 'again' ? 'Again' : 'Hard'})
                      </span>
                    </>
                  )}
                </div>
                <span className="font-mono-tabular">
                  {memoryMode === 'cram'
                    ? `${cramQueue.length} left to master`
                    : `${semesterQueue.length} due now`}
                </span>
              </div>

              {/* 3D Flip Card */}
              <div
                role="button"
                tabIndex={0}
                onClick={() => setFlipped((f) => !f)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') setFlipped((f) => !f);
                }}
                className="perspective-1000 cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-600 rounded-xl"
              >
                <div
                  className={`relative min-h-[280px] sm:min-h-[320px] w-full transition-transform duration-200 transform-style-3d ${
                    flipped ? 'rotate-y-180' : ''
                  }`}
                >
                  {/* Front Face */}
                  <div className="absolute inset-0 backface-hidden bg-white border border-slate-200 rounded-xl p-6 sm:p-8 flex flex-col justify-between overflow-y-auto">
                    <span className="text-xs font-medium text-slate-400">
                      Prompt · Click or press Space to reveal
                    </span>
                    <div className="text-lg sm:text-xl font-semibold text-slate-900 leading-relaxed text-center my-auto px-2 sm:px-4 max-w-full overflow-x-auto">
                      <InlineFormattedText text={activeCard.front} />
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-400 pt-2">
                      <span className="truncate max-w-[260px]">
                        Source: {activeCard.sourceReference || `Slide ${activeCard.sourcePage}`}
                      </span>
                      <span className="font-mono-tabular">Reviews: {activeCard.fsrsCard.reps}</span>
                    </div>
                  </div>

                  {/* Back Face */}
                  <div className="absolute inset-0 backface-hidden rotate-y-180 bg-slate-900 text-slate-50 border border-slate-800 rounded-xl p-6 sm:p-8 flex flex-col justify-between overflow-y-auto">
                    <span className="text-xs font-medium text-slate-400 truncate">
                      Verified Answer · {activeCard.sourceReference || `Slide ${activeCard.sourcePage}`}
                    </span>
                    <div className="text-base sm:text-lg text-slate-100 leading-relaxed text-center my-auto px-2 sm:px-4 max-w-full overflow-x-auto">
                      <InlineFormattedText text={activeCard.back} />
                    </div>
                    <div className="flex items-center justify-between text-xs text-slate-400 pt-2">
                      <span>Rate your recall below (keys 1–4)</span>
                      <span className="font-mono-tabular">
                        Memory strength: {activeCard.fsrsCard.stability.toFixed(1)}d
                      </span>
                    </div>
                  </div>
                </div>
              </div>

              {/* FSRS / Cram Rating Controls */}
              {flipped ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {ratingPreviews.map((item, idx) => {
                    const styleMap: Record<typeof item.label, string> = {
                      Again: 'border-red-200 bg-red-50 text-red-900 hover:bg-red-100',
                      Hard: 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100',
                      Good: 'border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100',
                      Easy: 'border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100',
                    };
                    const subText =
                      memoryMode === 'cram'
                        ? item.label === 'Again'
                          ? 'Re-queue (High)'
                          : item.label === 'Hard'
                          ? 'Re-queue (Med)'
                          : 'Master in Drill'
                        : `Next: ${item.intervalText}`;

                    return (
                      <button
                        key={item.label}
                        type="button"
                        onClick={() => void handleRateCard(item.grade)}
                        className={`border rounded-lg px-4 py-3 text-left transition-colors min-h-[44px] ${styleMap[item.label]}`}
                      >
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-semibold">{item.label}</span>
                          <span className="text-[11px] font-mono-tabular opacity-70">{idx + 1}</span>
                        </div>
                        <p className="mt-0.5 text-xs font-mono-tabular opacity-85">{subText}</p>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => setFlipped(true)}
                    className="px-6 min-h-[44px] text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
                  >
                    Reveal Answer
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 2: Study Guide (Split-Screen Markdown + Live Preview Editor) */}
      {activeTab === 'notes' && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900">Study Guide</h2>
              <p className="text-xs text-slate-500">
                Supports formatted notes &amp; math formulas ($x^2$ or $$E=mc^2$$), saved right on your device.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {(
                  [
                    { id: 'preview', label: 'Preview', icon: Eye },
                    { id: 'split', label: 'Split View', icon: Columns2 },
                    { id: 'editor', label: 'Edit Text', icon: Edit3 },
                  ] as const
                ).map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => setNotesMode(id)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      notesMode === id
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    {label}
                  </button>
                ))}
              </div>

              {notesMode !== 'preview' && (
                <>
                  {hasUnsavedNotes && (
                    <button
                      type="button"
                      onClick={() => setNotesDraft(deck.markdownNotes)}
                      className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                    >
                      Revert
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={savingNotes || !hasUnsavedNotes}
                    onClick={() => void handleSaveNotes()}
                    className="px-4 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 whitespace-nowrap"
                  >
                    {savingNotes ? 'Saving...' : hasUnsavedNotes ? 'Save Notes' : 'Saved'}
                  </button>
                </>
              )}
            </div>
          </div>

          {notesSavedNotice && (
            <p className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Study guide saved on this device.
            </p>
          )}

          {notesMode === 'preview' ? (
            <div className="max-w-3xl">
              <MarkdownRenderer content={notesDraft} />
            </div>
          ) : (
            <div
              className={
                notesMode === 'split' ? 'grid grid-cols-1 lg:grid-cols-2 gap-5 items-start' : 'space-y-3'
              }
            >
              {/* Editor Pane */}
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => insertMarkdownSnippet('\n## ', '')}
                      className="px-2 py-1 text-xs font-mono-tabular font-semibold text-slate-700 hover:bg-white rounded"
                    >
                      H2
                    </button>
                    <button
                      type="button"
                      onClick={() => insertMarkdownSnippet('**', '**')}
                      className="px-2 py-1 text-xs font-semibold text-slate-700 hover:bg-white rounded"
                    >
                      Bold
                    </button>
                    <button
                      type="button"
                      onClick={() => insertMarkdownSnippet('\n- ', '')}
                      className="px-2 py-1 text-xs font-medium text-slate-700 hover:bg-white rounded"
                    >
                      Bullet
                    </button>
                    <button
                      type="button"
                      onClick={() => insertMarkdownSnippet('\n$$\n', '\n$$\n')}
                      className="px-2 py-1 text-xs font-mono-tabular font-medium text-slate-700 hover:bg-white rounded"
                    >
                      Math Formula
                    </button>
                  </div>
                  <span className="text-[11px] font-mono-tabular text-slate-500">
                    {notesDraft.length.toLocaleString()} chars
                  </span>
                </div>

                <textarea
                  ref={notesTextareaRef}
                  rows={20}
                  value={notesDraft}
                  onChange={(e) => setNotesDraft(e.target.value)}
                  className="w-full p-4 text-sm font-mono-tabular bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30 min-h-[420px]"
                />
              </div>

              {/* Live Preview Pane (Split Screen) */}
              {notesMode === 'split' && (
                <div className="border border-slate-200 rounded-lg p-5 bg-white min-h-[468px] max-h-[600px] overflow-y-auto">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-3">
                    Live Rendered Preview
                  </p>
                  <MarkdownRenderer content={notesDraft} />
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Tab 3: Grounded Practice Quiz */}
      {activeTab === 'quiz' && (
        <div className="space-y-4 max-w-3xl">
          {quizzes.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4 text-xs text-slate-600">
                <span>
                  Score:{' '}
                  <strong className="font-mono-tabular text-slate-900">
                    {quizCorrectCount} / {quizzes.length}
                  </strong>
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  Answered Accuracy:{' '}
                  <strong className="font-mono-tabular text-slate-900">
                    {quizAnsweredCount > 0 ? `${quizAccuracyPct}%` : '—'}
                  </strong>
                </span>
              </div>
              {quizAnsweredCount > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedAnswers({})}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Reset Quiz
                </button>
              )}
            </div>
          )}

          {quizzes.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
              No quiz questions in this deck yet.
            </div>
          ) : (
            quizzes.map((q, idx) => {
              const picked = selectedAnswers[q.id];
              const isAnswered = picked !== undefined;
              const isCorrect = picked === q.correctIndex;
              const citation = q.sourceReference || `Slide ${q.sourcePage}`;

              return (
                <div
                  key={q.id}
                  className="bg-white border border-slate-200 rounded-xl p-6 space-y-4"
                >
                  <div className="flex items-start justify-between gap-4">
                    <h3 className="text-base font-semibold text-slate-900">
                      <span className="font-mono-tabular text-slate-400 mr-2">
                        {String(idx + 1).padStart(2, '0')}.
                      </span>
                      <InlineFormattedText text={q.question} />
                    </h3>
                    <span className="text-xs font-mono-tabular text-slate-500 whitespace-nowrap shrink-0">
                      {citation}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {q.options.map((opt, optIdx) => {
                      const selectedThis = picked === optIdx;
                      const correctOption = optIdx === q.correctIndex;
                      let optionStyle =
                        'border-slate-200 bg-white text-slate-800 hover:bg-slate-50';
                      if (isAnswered) {
                        if (correctOption) {
                          optionStyle =
                            'border-emerald-300 bg-emerald-50 text-emerald-900 font-medium';
                        } else if (selectedThis && !correctOption) {
                          optionStyle = 'border-red-300 bg-red-50 text-red-900';
                        } else {
                          optionStyle = 'border-slate-100 bg-slate-50 text-slate-400';
                        }
                      }

                      return (
                        <button
                          key={optIdx}
                          type="button"
                          onClick={() => void handleQuizSelect(q, optIdx)}
                          className={`text-left px-3.5 py-2.5 text-sm border rounded-lg transition-colors flex items-center justify-between gap-2 min-h-[44px] ${optionStyle}`}
                        >
                          <span>
                            <InlineFormattedText text={opt} />
                          </span>
                          {isAnswered && correctOption && (
                            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                          )}
                          {isAnswered && selectedThis && !correctOption && (
                            <XCircle className="w-4 h-4 text-red-700 shrink-0" />
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {isAnswered && (
                    <div
                      className={`p-3.5 rounded-lg text-xs leading-relaxed space-y-1 ${
                        isCorrect
                          ? 'bg-emerald-50 text-emerald-900'
                          : 'bg-slate-100 text-slate-800'
                      }`}
                    >
                      <p>
                        <span className="font-semibold mr-1.5">
                          {isCorrect ? 'Correct:' : 'Explanation:'}
                        </span>
                        <InlineFormattedText text={q.explanation} />
                      </p>
                      <p className="font-mono-tabular text-[11px] opacity-75">
                        From: {citation}
                      </p>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Tab 4: Save & Cloud Sync */}
      {activeTab === 'export' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Save &amp; Back Up Your Study Kit</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Download your study notes, Anki flashcards, or a backup file so you can study offline anytime or share with friends.
            </p>
            <div className="flex flex-wrap gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => exportDeckAsMarkdown(deck, cards, quizzes)}
                className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download Study Notes
              </button>
              <button
                type="button"
                onClick={() => exportDeckAsAnkiTsv(deck, cards)}
                className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Export to Anki
              </button>
              <button
                type="button"
                onClick={() => exportSingleDeckAsJson(deck, cards, quizzes)}
                className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                <FileJson className="w-3.5 h-3.5" />
                Save StudyPal Backup File
              </button>
              <button
                type="button"
                disabled={importingJson}
                onClick={() => jsonImportInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 disabled:opacity-50 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                {importingJson ? 'Opening...' : 'Open StudyPal Backup File'}
              </button>
              <input
                ref={jsonImportInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleImportJsonFile(e)}
                className="hidden"
              />
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h2 className="text-base font-semibold text-slate-900">Account Sync &amp; Course Hub</h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Back up privately to your Google account or share with classmates on the Course Hub under{' '}
              <span className="font-mono-tabular font-medium text-slate-800">{deck.courseCode}</span>{' '}
              ({userUniversity} · {userDepartment}).
            </p>
            <div className="flex flex-wrap gap-3 pt-2">
              <button
                type="button"
                disabled={syncingAction !== null}
                onClick={() => void handlePublishToHub()}
                className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50 whitespace-nowrap"
              >
                <Globe className="w-3.5 h-3.5" />
                {syncingAction === 'hub' ? 'Sharing...' : 'Share to Course Hub'}
              </button>
              <button
                type="button"
                disabled={syncingAction !== null}
                onClick={() => void handleSyncToCloud()}
                className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
              >
                <Cloud className="w-3.5 h-3.5" />
                {syncingAction === 'cloud' ? 'Saving...' : 'Save to My Account'}
              </button>
            </div>
            {syncMessage && (
              <p className="text-xs font-medium text-emerald-700">{syncMessage}</p>
            )}
            {syncError && (
              <p className="text-xs font-medium text-red-700 break-words">{syncError}</p>
            )}
            {deck.syncedDeckId && (
              <p className="text-xs text-slate-500 flex items-center gap-1.5">
                <Eye className="w-3.5 h-3.5" />
                Backed up to your account
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
