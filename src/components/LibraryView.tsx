import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Clock,
  Flame,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type { LocalCard, LocalDeck, LocalQuizQuestion } from '../lib/db.ts';
import { importStudyPalJsonFile } from '../lib/exportUtils.ts';
import { toFriendlyError } from '../lib/friendlyErrors.ts';
import { getHoursUntilExam, isCardDue, isCramRecommended } from '../lib/fsrsEngine.ts';

interface LibraryViewProps {
  decks: LocalDeck[];
  cards: LocalCard[];
  quizzes: LocalQuizQuestion[];
  onOpenDeck: (deckId: string) => void;
  onGoIngest: () => void;
  onDeleteDeck: (deckId: string) => void;
  onImportedDecks: (deckIds: string[]) => Promise<void>;
}

export function LibraryView({
  decks,
  cards,
  quizzes,
  onOpenDeck,
  onGoIngest,
  onDeleteDeck,
  onImportedDecks,
}: LibraryViewProps) {
  const [search, setSearch] = useState('');
  const [courseFilter, setCourseFilter] = useState('ALL');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const handleJsonImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImportError(null);
    setImportStatus(null);
    try {
      const res = await importStudyPalJsonFile(file);
      setImportStatus(
        `Imported ${res.deckCount} deck${res.deckCount === 1 ? '' : 's'} (${res.cardCount} cards, ${res.quizCount} quiz items).`
      );
      await onImportedDecks(res.importedDeckIds);
    } catch (err) {
      setImportError(
        toFriendlyError(
          err,
          "This file couldn't be opened—please choose a valid StudyPal Backup File."
        )
      );
    }
  };

  const courses = useMemo(() => {
    const unique = Array.from(new Set(decks.map((d) => d.courseCode.toUpperCase()))).sort();
    return ['ALL', ...unique];
  }, [decks]);

  const metrics = useMemo(() => {
    const now = new Date();
    const dueCount = cards.filter((c) => isCardDue(c.fsrsCard, now)).length;
    const masteredCount = cards.filter((c) => c.fsrsCard.stability >= 7).length;
    const urgentExams = decks.filter((d) => isCramRecommended(d.examDate)).length;
    return {
      totalDecks: decks.length,
      dueCount,
      masteredCount,
      urgentExams,
    };
  }, [decks, cards]);

  const filteredDecks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return decks.filter((deck) => {
      const matchesCourse =
        courseFilter === 'ALL' || deck.courseCode.toUpperCase() === courseFilter;
      const matchesSearch =
        !q ||
        deck.title.toLowerCase().includes(q) ||
        deck.courseCode.toLowerCase().includes(q) ||
        deck.markdownNotes.toLowerCase().includes(q);
      return matchesCourse && matchesSearch;
    });
  }, [decks, search, courseFilter]);

  return (
    <div className="space-y-8">
      {/* Hero Header & Primary Metric Strip */}
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-6 pb-6 border-b border-blue-200">
        <div className="space-y-2 max-w-2xl">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance">
            Your Study Library
          </h1>
          <p className="text-[15px] text-slate-700 leading-relaxed">
            All your saved study decks, notes, and review schedules are stored safely right on your device so you can study anytime, anywhere.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <label className="inline-flex items-center justify-center gap-2 px-4 min-h-[42px] text-sm font-medium text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap">
            <Upload className="w-4 h-4" />
            Open Backup File
            <input
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => void handleJsonImport(e)}
            />
          </label>
          <button
            type="button"
            onClick={onGoIngest}
            className="inline-flex items-center justify-center gap-2 px-4 min-h-[42px] text-sm font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            New Study Kit
          </button>
        </div>
      </div>

      {importStatus && (
        <div className="flex items-center gap-2 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-3">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{importStatus}</span>
        </div>
      )}
      {importError && (
        <div className="text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          {importError}
        </div>
      )}

      {/* Unboxed 4-Column KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-6 pb-6 border-b border-blue-200">
        <div>
          <p className="text-xs font-medium text-slate-600">Cards Due for Smart Review</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 font-mono-tabular">
            {metrics.dueCount}
          </p>
          <p className="mt-0.5 text-xs text-slate-600">ready to practice</p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-600">Mastered Recall</p>
          <p className="mt-1 text-2xl font-bold text-emerald-700 font-mono-tabular">
            {metrics.masteredCount}
          </p>
          <p className="mt-0.5 text-xs text-slate-600">long-term memory</p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-600">Exam Cram Mode Active</p>
          <p className="mt-1 text-2xl font-bold text-amber-700 font-mono-tabular">
            {metrics.urgentExams}
          </p>
          <p className="mt-0.5 text-xs text-slate-600">tests in next 3 days</p>
        </div>
        <div>
          <p className="text-xs font-medium text-slate-600">Active Decks</p>
          <p className="mt-1 text-2xl font-bold text-slate-900 font-mono-tabular">
            {metrics.totalDecks}
          </p>
          <p className="mt-0.5 text-xs text-slate-600">saved offline</p>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-center">
        <div className="relative">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search decks, courses, or notes..."
            className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-blue-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600"
          />
        </div>

        <div className="md:col-span-1 lg:col-span-2 flex md:justify-end">
          <div className="flex items-center gap-1 p-1 bg-blue-200/60 rounded-lg overflow-x-auto max-w-full">
            {courses.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setCourseFilter(code)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  courseFilter === code
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {code === 'ALL' ? 'All Courses' : code}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Deck Grid */}
      {filteredDecks.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
          <div className="mx-auto w-10 h-10 rounded-lg bg-slate-100 flex items-center justify-center text-slate-600">
            <BookOpen className="w-5 h-5" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">No study decks match your filter</h2>
            <p className="text-sm text-slate-500 max-w-md mx-auto">
              Upload a PDF, Word doc, or note photo, paste your notes, or record a voice memo to create flashcards and quizzes in seconds.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoIngest}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors"
          >
            <Plus className="w-4 h-4" />
            Create Your First Deck
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredDecks.map((deck) => {
            const deckCards = cards.filter((c) => c.deckId === deck.id);
            const deckQuizzes = quizzes.filter((q) => q.deckId === deck.id);
            const dueCount = deckCards.filter((c) => isCardDue(c.fsrsCard)).length;
            const hoursUntil = getHoursUntilExam(deck.examDate);
            const cramActive = isCramRecommended(deck.examDate);

            return (
              <article
                key={deck.id}
                className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-5 hover:border-slate-300 transition-colors"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-mono-tabular font-medium text-slate-700">
                      {deck.courseCode}
                    </span>
                    <div className="flex items-center gap-1.5">
                      <span>{deckCards.length} cards</span>
                      <span aria-hidden="true">·</span>
                      <span>{deckQuizzes.length} quiz</span>
                    </div>
                  </div>

                  <h3 className="text-base font-semibold text-slate-900 leading-snug line-clamp-2">
                    {deck.title}
                  </h3>

                  {(deck.level || deck.semester) && (
                    <p className="text-xs text-slate-500 truncate">
                      {[deck.level, deck.semester].filter(Boolean).join(' · ')}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600 pt-1">
                    <span className="inline-flex items-center gap-1 font-medium text-sky-700">
                      <Clock className="w-3.5 h-3.5" />
                      <span className="font-mono-tabular">{dueCount}</span> due now
                    </span>
                    {cramActive && hoursUntil !== null && (
                      <span className="inline-flex items-center gap-1 font-medium text-amber-700">
                        <Flame className="w-3.5 h-3.5" />
                        Exam in <span className="font-mono-tabular">{Math.max(1, Math.round(hoursUntil))}h</span> (Cram ready)
                      </span>
                    )}
                    {!cramActive && hoursUntil !== null && hoursUntil > 72 && (
                      <span className="text-slate-500 font-mono-tabular">
                        Exam in {Math.round(hoursUntil / 24)}d
                      </span>
                    )}
                  </div>
                </div>

                <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => onOpenDeck(deck.id)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap"
                  >
                    Study Deck
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>

                  {confirmDeleteId === deck.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          onDeleteDeck(deck.id);
                          setConfirmDeleteId(null);
                        }}
                        className="px-2.5 py-1.5 text-xs font-medium text-white bg-red-600 rounded-md hover:bg-red-700"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(deck.id)}
                      aria-label={`Delete ${deck.title}`}
                      className="p-2 text-slate-400 hover:text-red-600 rounded-lg transition-colors"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
