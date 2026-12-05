import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowUp,
  Award,
  BadgeCheck,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  GitFork,
  Loader2,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Send,
  ShieldCheck,
  X,
} from 'lucide-react';
import { createEmptyCard } from 'ts-fsrs';
import { localDb } from '../lib/db.ts';
import {
  acceptCloudAnswerWithPayout,
  createCloudQuestion,
  fetchUserUpvotedSharedDeckIds,
  getQuestionPayout,
  submitCloudAnswer,
  subscribeQuestionAnswers,
  subscribeQuestions,
  subscribeSharedDecks,
  subscribeUserPayouts,
  upvoteCloudAnswer,
  upvoteSharedDeck,
  type AcceptedPayoutResult,
  type CloudAnswer,
  type CloudPayout,
  type CloudQuestion,
  type PreferredCurrency,
  type SharedDeck,
} from '../lib/firebase.ts';
import { InlineFormattedText, MarkdownRenderer } from './MarkdownRenderer.tsx';
import { qualityCheckClient, getActiveGeminiApiKey, safeResponseJson } from '../lib/geminiBrowser.ts';

interface CourseHubViewProps {
  mode: 'decks' | 'bounties';
  user: User | null;
  userUniversity: string;
  userDepartment: string;
  userPreferredCurrency: PreferredCurrency;
  onOpenSettings?: () => void;
  onRequestSignIn: () => void;
  onImportedDeck: (deckId: string) => Promise<void>;
}

type HubSection = 'decks' | 'bounties';

interface RubricResult {
  clarityScore: number;
  accuracyScore: number;
  relevanceScore: number;
  aiQualityScore: number;
  isRelevant: boolean;
  isSubstantive: boolean;
  passed: boolean;
  feedback: string;
}

interface WebhookReceipt {
  dispatched: boolean;
  mode: 'live_webhook' | 'simulation';
  endpoint: string;
  statusCode: number;
  message?: string;
  webhookPayload: Record<string, unknown>;
}

function formatMoney(cents: number, currency: string): string {
  const amount = (cents / 100).toFixed(2);
  const symbolMap: Record<string, string> = {
    USD: '$',
    NGN: '₦',
    EUR: '€',
    GBP: '£',
  };
  return `${symbolMap[currency] ?? '$'}${amount}`;
}

function normalizeDisplayScore(rawScore: number): number {
  if (rawScore > 10) {
    return Math.max(1, Math.min(10, Math.round(rawScore / 10)));
  }
  return Math.max(1, Math.min(10, Math.round(rawScore)));
}

export function CourseHubView({
  mode,
  user,
  userUniversity,
  userDepartment,
  userPreferredCurrency,
  onOpenSettings,
  onRequestSignIn,
  onImportedDeck,
}: CourseHubViewProps) {
  const [section, setSection] = useState<HubSection>(mode);
  const [search, setSearch] = useState('');
  const [universityFilter, setUniversityFilter] = useState('ALL');
  const [courseFilter, setCourseFilter] = useState('ALL');

  useEffect(() => {
    setSection(mode);
    if (mode === 'decks') setSelectedQuestion(null);
  }, [mode]);

  // Public Course Hub Shared Decks (shared_decks)
  const [sharedDecks, setSharedDecks] = useState<SharedDeck[]>([]);
  const [upvotedDeckIds, setUpvotedDeckIds] = useState<Set<string>>(() => new Set());
  const [previewDeck, setPreviewDeck] = useState<SharedDeck | null>(null);
  const [hubError, setHubError] = useState<string | null>(null);

  // Questions & Answers
  const [questions, setQuestions] = useState<CloudQuestion[]>([]);
  const [selectedQuestion, setSelectedQuestion] = useState<CloudQuestion | null>(null);
  const [answers, setAnswers] = useState<CloudAnswer[]>([]);
  const [payouts, setPayouts] = useState<CloudPayout[]>([]);

  // Ask Question Form (UC14)
  const [showAskModal, setShowAskModal] = useState(false);
  const [qUniversity, setQUniversity] = useState(userUniversity || 'Open Campus');
  const [qCourse, setQCourse] = useState('CSC-201');
  const [qTitle, setQTitle] = useState('');
  const [qBody, setQBody] = useState('');
  const [attachBounty, setAttachBounty] = useState(true);
  const [qBountyCents, setQBountyCents] = useState(500);
  const [qCurrency, setQCurrency] = useState<PreferredCurrency>(userPreferredCurrency);
  const [postingQuestion, setPostingQuestion] = useState(false);

  // Submit Answer & AI Rubric Form (UC15, UC16)
  const [answerBody, setAnswerBody] = useState('');
  const [checkingQuality, setCheckingQuality] = useState(false);
  const [rubricPreview, setRubricPreview] = useState<RubricResult | null>(null);

  // Payout Release & Webhook Confirmation Modal (UC17)
  const [payoutProvider, setPayoutProvider] = useState<'reloadly' | 'tremendous'>('reloadly');
  const [acceptingAnswerId, setAcceptingAnswerId] = useState<string | null>(null);
  const [payoutModalData, setPayoutModalData] = useState<AcceptedPayoutResult | null>(null);
  const [webhookProvider, setWebhookProvider] = useState<'reloadly' | 'tremendous'>('reloadly');
  const [recipientContact, setRecipientContact] = useState('');
  const [triggeringWebhook, setTriggeringWebhook] = useState(false);
  const [webhookReceipt, setWebhookReceipt] = useState<WebhookReceipt | null>(null);
  const [webhookError, setWebhookError] = useState<string | null>(null);

  const [actionStatus, setActionStatus] = useState<string | null>(null);

  useEffect(() => {
    setQCurrency(userPreferredCurrency);
  }, [userPreferredCurrency]);

  useEffect(() => {
    setQUniversity(userUniversity || 'Open Campus');
  }, [userUniversity]);

  useEffect(() => {
    const unsubDecks = subscribeSharedDecks(
      (items) => setSharedDecks(items),
      (err) => setHubError(err.message)
    );
    const unsubQuestions = subscribeQuestions(
      (items) => {
        setQuestions(items);
        setSelectedQuestion((curr) =>
          curr ? items.find((q) => q.id === curr.id) ?? curr : null
        );
      },
      (err) => setHubError(err.message)
    );
    return () => {
      unsubDecks();
      unsubQuestions();
    };
  }, []);

  useEffect(() => {
    const handleKeyUpdate = () => {
      const key = getActiveGeminiApiKey();
      if (key && (key.startsWith('AQ.') || key.startsWith('AIza'))) {
        setHubError((prev) => (prev && prev.includes('Settings (⚙️)') ? null : prev));
      }
    };
    window.addEventListener('studypal_api_key_updated', handleKeyUpdate);
    window.addEventListener('storage', handleKeyUpdate);
    return () => {
      window.removeEventListener('studypal_api_key_updated', handleKeyUpdate);
      window.removeEventListener('storage', handleKeyUpdate);
    };
  }, []);

  useEffect(() => {
    if (!user || sharedDecks.length === 0) {
      if (!user) setUpvotedDeckIds(new Set());
      return;
    }
    let active = true;
    void fetchUserUpvotedSharedDeckIds(
      sharedDecks.map((d) => d.id),
      user.uid
    ).then((ids) => {
      if (active) setUpvotedDeckIds(ids);
    });
    return () => {
      active = false;
    };
  }, [user, sharedDecks]);

  useEffect(() => {
    setRubricPreview(null);
    if (!selectedQuestion) {
      setAnswers([]);
      return;
    }
    const unsub = subscribeQuestionAnswers(
      selectedQuestion.id,
      (items) => setAnswers(items),
      (err) => setHubError(err.message)
    );
    return () => unsub();
  }, [selectedQuestion?.id]);

  useEffect(() => {
    if (!user) {
      setPayouts([]);
      return;
    }
    return subscribeUserPayouts(user.uid, setPayouts);
  }, [user]);

  const universities = useMemo(() => {
    return ['ALL', ...Array.from(new Set(sharedDecks.map((d) => d.university))).sort()];
  }, [sharedDecks]);

  const hubCourses = useMemo(() => {
    return [
      'ALL',
      ...Array.from(new Set(sharedDecks.map((d) => d.course_code.toUpperCase()))).sort(),
    ];
  }, [sharedDecks]);

  const filteredDecks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sharedDecks.filter((d) => {
      const matchUni = universityFilter === 'ALL' || d.university === universityFilter;
      const matchCourse =
        courseFilter === 'ALL' || d.course_code.toUpperCase() === courseFilter;
      const matchQuery =
        !q ||
        d.title.toLowerCase().includes(q) ||
        d.course_code.toLowerCase().includes(q) ||
        d.university.toLowerCase().includes(q) ||
        (d.department || '').toLowerCase().includes(q);
      return matchUni && matchCourse && matchQuery;
    });
  }, [sharedDecks, search, universityFilter, courseFilter]);

  const filteredQuestions = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return questions;
    return questions.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.courseCode.toLowerCase().includes(q) ||
        item.university.toLowerCase().includes(q) ||
        item.bodyMarkdown.toLowerCase().includes(q)
    );
  }, [questions, search]);

  const handleImportOrFork = async (sharedDeck: SharedDeck, asFork: boolean) => {
    const now = new Date();
    const localId = `deck-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    await localDb.decks.add({
      id: localId,
      title: asFork ? `${sharedDeck.title} (Fork)` : sharedDeck.title,
      courseCode: sharedDeck.course_code,
      university: sharedDeck.university,
      semester: sharedDeck.semester,
      markdownNotes: sharedDeck.markdownNotes,
      sourceType: 'hub_import',
      forkedFromId: sharedDeck.id,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    });

    await localDb.cards.bulkAdd(
      sharedDeck.cards.map((c, idx) => ({
        id: `${localId}-c${idx}`,
        deckId: localId,
        front: c.front,
        back: c.back,
        sourcePage: c.sourcePage,
        sourceReference: c.sourceReference,
        difficultyTag: c.difficultyTag,
        fsrsCard: createEmptyCard(now),
        createdAt: now.toISOString(),
      }))
    );

    await localDb.quizzes.bulkAdd(
      sharedDeck.quiz.map((q, idx) => ({
        id: `${localId}-q${idx}`,
        deckId: localId,
        question: q.question,
        options: q.options,
        correctIndex: q.correctIndex,
        explanation: q.explanation,
        sourcePage: q.sourcePage,
        sourceReference: q.sourceReference,
        attemptCount: 0,
      }))
    );

    setPreviewDeck(null);
    await onImportedDeck(localId);
  };

  const handleUpvoteDeck = async (deckId: string) => {
    if (!user) {
      onRequestSignIn();
      return;
    }
    if (upvotedDeckIds.has(deckId)) {
      setActionStatus('You already upvoted this deck.');
      return;
    }
    setHubError(null);
    try {
      const outcome = await upvoteSharedDeck(deckId, user.uid);
      setUpvotedDeckIds((prev) => {
        const next = new Set(prev);
        next.add(deckId);
        return next;
      });
      if (outcome === 'already_upvoted') {
        setActionStatus('You already upvoted this deck.');
      }
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Unable to upvote.');
    }
  };

  const handleCreateQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequestSignIn();
      return;
    }
    setPostingQuestion(true);
    setHubError(null);
    try {
      const effectiveBountyCents = attachBounty ? Math.max(100, qBountyCents) : 0;
      const qId = await createCloudQuestion({
        user,
        authorName: user.displayName || 'Student',
        university: qUniversity.trim() || userUniversity || 'Open Campus',
        courseCode: qCourse,
        title: qTitle,
        bodyMarkdown: qBody,
        bountyCents: effectiveBountyCents,
        currency: qCurrency,
      });
      setShowAskModal(false);
      setQTitle('');
      setQBody('');
      setActionStatus(
        effectiveBountyCents > 0
          ? `Posted question (${qId}) with escrowed ${formatMoney(effectiveBountyCents, qCurrency)} bounty.`
          : `Posted question (${qId}) to Q&A Bounties (status: none).`
      );
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Failed to post question.');
    } finally {
      setPostingQuestion(false);
    }
  };

  const handleSubmitAnswer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequestSignIn();
      return;
    }
    if (!selectedQuestion) return;
    setCheckingQuality(true);
    setHubError(null);
    setRubricPreview(null);

    try {
      if (!getActiveGeminiApiKey()) {
        throw new Error('MISSING_API_KEY');
      }

      const rubric = await qualityCheckClient(
        selectedQuestion.title,
        selectedQuestion.bodyMarkdown,
        answerBody
      );
      setRubricPreview(rubric as RubricResult);

      if (!rubric.passed || rubric.aiQualityScore < 6) {
        setHubError(
          `Blocked by AI Quality Pre-Check (${rubric.aiQualityScore}/10 — minimum 6/10 required): ${rubric.feedback}`
        );
        return;
      }

      const enrichedFeedback = `Clarity ${rubric.clarityScore}/10 · Accuracy ${rubric.accuracyScore}/10 · Relevance ${rubric.relevanceScore}/10 — ${rubric.feedback}`;

      await submitCloudAnswer({
        questionId: selectedQuestion.id,
        user,
        authorName: user.displayName || 'Student',
        bodyMarkdown: answerBody,
        aiQualityScore: rubric.aiQualityScore,
        aiFeedback: enrichedFeedback,
      });
      setAnswerBody('');
      setActionStatus(
        `Verified Quality (${rubric.aiQualityScore}/10) — Answer published to ${selectedQuestion.courseCode}.`
      );
    } catch (err) {
      if (
        err instanceof Error &&
        (err.message === 'MISSING_API_KEY' || err.message.includes('Settings (⚙️)'))
      ) {
        setHubError('Please paste a valid Gemini API key (starts with AQ. or AIza...) in Settings (⚙️).');
      } else {
        setHubError(err instanceof Error ? err.message : 'Unable to post answer.');
      }
    } finally {
      setCheckingQuality(false);
    }
  };

  const handleAcceptAnswer = async (answer: CloudAnswer) => {
    if (!user || !selectedQuestion) {
      onRequestSignIn();
      return;
    }
    if (answer.authorId === user.uid) {
      setHubError('Anti-collusion check: Question Authors cannot accept or release bounties to their own answers.');
      return;
    }
    setAcceptingAnswerId(answer.id);
    setHubError(null);
    setWebhookReceipt(null);
    setWebhookError(null);

    try {
      const payout = await acceptCloudAnswerWithPayout({
        question: selectedQuestion,
        answer,
        payerUid: user.uid,
        provider: payoutProvider,
      });

      if (payout) {
        setWebhookProvider(payout.provider);
        setPayoutModalData(payout);
        setActionStatus(
          `Question updated to paid and ${answer.authorName}'s answer accepted. Ready to trigger ${payout.provider === 'reloadly' ? 'Reloadly' : 'Tremendous'} webhook.`
        );
      } else {
        setActionStatus(`Marked ${answer.authorName}'s answer as accepted.`);
      }
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Unable to accept answer.');
    } finally {
      setAcceptingAnswerId(null);
    }
  };

  const handleReopenPaidPayoutModal = async (question: CloudQuestion) => {
    setHubError(null);
    setWebhookReceipt(null);
    setWebhookError(null);
    try {
      const payoutDoc = await getQuestionPayout(question.id);
      if (!payoutDoc) {
        setHubError('Payout settlement record was not found for this question.');
        return;
      }
      setWebhookProvider(payoutDoc.provider);
      setPayoutModalData({
        questionId: payoutDoc.questionId,
        payerId: payoutDoc.payerId,
        winnerId: payoutDoc.winnerId,
        winnerName: payoutDoc.winnerName,
        provider: payoutDoc.provider,
        amountCents: payoutDoc.amountCents,
        platformFeeCents: payoutDoc.platformFeeCents,
        currency: question.currency,
        txRef: payoutDoc.txRef,
        status: 'fulfilled',
      });
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Unable to load payout record.');
    }
  };

  const handleTriggerPayoutWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutModalData) return;
    setTriggeringWebhook(true);
    setWebhookError(null);
    setWebhookReceipt(null);

    try {
      const res = await fetch('/api/bounties/trigger-payout-webhook', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          questionId: payoutModalData.questionId,
          txRef: payoutModalData.txRef,
          provider: webhookProvider,
          amountCents: payoutModalData.amountCents,
          platformFeeCents: payoutModalData.platformFeeCents,
          currency: payoutModalData.currency,
          payerId: payoutModalData.payerId,
          winnerId: payoutModalData.winnerId,
          winnerName: payoutModalData.winnerName,
          recipientContact: recipientContact.trim() || undefined,
        }),
      });
      const data = await safeResponseJson(res);
      if (!res.ok) {
        throw new Error(data.error || 'Webhook trigger failed.');
      }
      setWebhookReceipt(data as WebhookReceipt);
    } catch (err) {
      setWebhookError(err instanceof Error ? err.message : 'Unable to dispatch webhook.');
    } finally {
      setTriggeringWebhook(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div className="space-y-1.5 max-w-2xl">
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            {section === 'decks' ? 'Course Hub' : 'Q&A Bounties'}
          </h1>
          <p className="text-[15px] text-slate-600">
            {section === 'decks'
              ? 'Discover public classmate decks organized by university and course code. Both Guests and signed-in students can import or fork any deck offline.'
              : `Ask conceptual questions (${userDepartment}), attach optional gift card or airtime bounties, and reward AI-verified peer explanations.`}
          </p>
        </div>

        {section === 'bounties' && (
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => (user ? setShowAskModal(true) : onRequestSignIn())}
              className="inline-flex items-center justify-center gap-1.5 px-4 min-h-[44px] text-xs font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700 whitespace-nowrap shrink-0"
            >
              <Plus className="w-4 h-4" />
              Post Question
            </button>
          </div>
        )}
      </div>

      {/* Search & University / Course Filters */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              section === 'decks'
                ? 'Search shared decks by title, university, department, or course...'
                : 'Search Q&A threads by university, course code, or topic...'
            }
            className="w-full pl-9 pr-3 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
          />
        </div>

        {section === 'decks' && (
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter by university"
              value={universityFilter}
              onChange={(e) => setUniversityFilter(e.target.value)}
              className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 min-h-[40px]"
            >
              {universities.map((u) => (
                <option key={u} value={u}>
                  {u === 'ALL' ? 'All Universities' : u}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by course code"
              value={courseFilter}
              onChange={(e) => setCourseFilter(e.target.value)}
              className="px-3 py-2 text-xs font-mono-tabular font-medium bg-white border border-slate-200 rounded-lg text-slate-700 min-h-[40px]"
            >
              {hubCourses.map((c) => (
                <option key={c} value={c}>
                  {c === 'ALL' ? 'All Courses' : c}
                </option>
              ))}
            </select>
          </div>
        )}

        {payouts.length > 0 && (
          <div className="text-xs text-emerald-800 font-medium flex items-center gap-2">
            <Award className="w-4 h-4" />
            <span>
              Earned{' '}
              <span className="font-mono-tabular font-semibold">
                {payouts.length}
              </span>{' '}
              verified bounty payout{payouts.length > 1 ? 's' : ''}
            </span>
          </div>
        )}
      </div>

      {actionStatus && (
        <div className="flex items-center justify-between gap-3 p-3.5 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg">
          <span>{actionStatus}</span>
          <button type="button" onClick={() => setActionStatus(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {hubError && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 text-xs font-medium text-red-900 bg-red-50 border border-red-200 rounded-lg">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <span className="break-words">{hubError}</span>
          </div>
          <div className="flex items-center gap-2">
            {hubError.includes('Settings (⚙️)') && onOpenSettings && (
              <button
                type="button"
                onClick={onOpenSettings}
                className="px-3 py-1.5 text-xs font-semibold text-white bg-red-700 rounded-md hover:bg-red-800 whitespace-nowrap"
              >
                Open Settings
              </button>
            )}
            <button type="button" onClick={() => setHubError(null)}>
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* SECTION 1: SHARED COURSE DECKS */}
      {section === 'decks' && (
        <>
          {filteredDecks.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
              <h2 className="text-base font-semibold text-slate-900">
                No public course decks published yet
              </h2>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                Open any deck in your local Library and choose &ldquo;Publish to Course Hub&rdquo; under Export &amp; Sync to share it with classmates.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {filteredDecks.map((deck) => {
                const hasUpvoted = upvotedDeckIds.has(deck.id);
                return (
                  <article
                    key={deck.id}
                    className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-5"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                        <span className="font-mono-tabular font-semibold text-slate-700">
                          {deck.course_code}
                        </span>
                        <span className="truncate text-right">
                          {deck.university} · {deck.semester}
                        </span>
                      </div>
                      <h3 className="text-base font-semibold text-slate-900 leading-snug">
                        {deck.title}
                      </h3>
                      <p className="text-xs text-slate-500">
                        {deck.department || 'General Studies'} · By {deck.ownerName} ·{' '}
                        <span className="font-mono-tabular">{deck.cardsCount}</span> cards
                      </p>
                    </div>

                    <div className="pt-4 border-t border-slate-100 flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => void handleImportOrFork(deck, true)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 whitespace-nowrap"
                      >
                        <GitFork className="w-3.5 h-3.5" />
                        Import / Fork Deck
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setPreviewDeck(deck)}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900"
                        >
                          Preview
                        </button>
                        <button
                          type="button"
                          aria-pressed={hasUpvoted}
                          disabled={hasUpvoted}
                          onClick={() => void handleUpvoteDeck(deck.id)}
                          title={hasUpvoted ? 'Already upvoted' : 'Upvote this shared deck'}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-lg font-mono-tabular transition-colors ${
                            hasUpvoted
                              ? 'bg-emerald-50 border border-emerald-200 text-emerald-800 cursor-default'
                              : 'text-slate-700 bg-slate-100 hover:bg-slate-200'
                          }`}
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                          <span>{hasUpvoted ? `Upvoted · ${deck.upvotes}` : deck.upvotes}</span>
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {/* Deck Preview Modal */}
          {previewDeck && (
            <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
              <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden">
                <div className="p-5 border-b border-slate-200 flex items-start justify-between gap-4">
                  <div>
                    <p className="text-xs font-mono-tabular text-slate-500">
                      {previewDeck.course_code} · {previewDeck.university} ·{' '}
                      {previewDeck.department || 'General Studies'} · {previewDeck.cardsCount} cards
                    </p>
                    <h2 className="text-lg font-bold text-slate-900 mt-0.5">
                      {previewDeck.title}
                    </h2>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewDeck(null)}
                    className="p-1.5 text-slate-400 hover:text-slate-900"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
                <div className="p-5 overflow-y-auto space-y-5">
                  <div className="space-y-2">
                    <h3 className="text-xs font-semibold text-slate-500">Sample Flashcards</h3>
                    {previewDeck.cards.slice(0, 4).map((c, i) => (
                      <div key={i} className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1">
                        <p className="text-sm font-semibold text-slate-900">
                          <InlineFormattedText text={c.front} />
                        </p>
                        <p className="text-xs text-slate-600">
                          <InlineFormattedText text={c.back} />
                        </p>
                      </div>
                    ))}
                  </div>
                  <div className="pt-2 border-t border-slate-100">
                    <MarkdownRenderer content={previewDeck.markdownNotes.slice(0, 1200)} />
                  </div>
                </div>
                <div className="p-4 border-t border-slate-200 flex items-center justify-end gap-2 bg-slate-50">
                  <button
                    type="button"
                    onClick={() => void handleImportOrFork(previewDeck, true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-100"
                  >
                    <GitFork className="w-3.5 h-3.5" />
                    Fork &amp; Customize
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleImportOrFork(previewDeck, false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Import to Local Library
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* SECTION 2: PEER Q&A & ESCROWED BOUNTIES */}
      {section === 'bounties' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Question List */}
          <div className="lg:col-span-5 space-y-3">
            {filteredQuestions.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                <p className="text-sm font-medium text-slate-900">No questions posted yet</p>
                <p className="text-xs text-slate-500">
                  Ask a tough conceptual question tagged with your University &amp; Course Code, and attach an optional micro-bounty.
                </p>
                <button
                  type="button"
                  onClick={() => (user ? setShowAskModal(true) : onRequestSignIn())}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Post First Question
                </button>
              </div>
            ) : (
              filteredQuestions.map((q) => {
                const isSelected = selectedQuestion?.id === q.id;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => setSelectedQuestion(q)}
                    className={`w-full text-left bg-white border rounded-xl p-4 space-y-2 transition-colors ${
                      isSelected
                        ? 'border-sky-600 ring-1 ring-sky-600'
                        : 'border-slate-200 hover:border-slate-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono-tabular font-semibold text-slate-700 truncate">
                        {q.courseCode} · {q.university}
                      </span>
                      {q.bountyCents > 0 ? (
                        <span
                          className={`font-mono-tabular font-semibold shrink-0 ${
                            q.bountyStatus === 'paid'
                              ? 'text-emerald-700'
                              : 'text-amber-700'
                          }`}
                        >
                          {formatMoney(q.bountyCents, q.currency)} · {q.bountyStatus}
                        </span>
                      ) : (
                        <span className="font-mono-tabular text-slate-400 shrink-0">
                          {q.bountyStatus}
                        </span>
                      )}
                    </div>
                    <h3 className="text-sm font-semibold text-slate-900 leading-snug">
                      <InlineFormattedText text={q.title} />
                    </h3>
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>{q.authorName}</span>
                      <span className="inline-flex items-center gap-1 font-mono-tabular">
                        <MessageSquare className="w-3.5 h-3.5" />
                        {q.answersCount}
                      </span>
                    </div>
                  </button>
                );
              })
            )}
          </div>

          {/* Question Detail & Answers */}
          <div className="lg:col-span-7">
            {!selectedQuestion ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-2">
                <MessageSquare className="w-6 h-6 text-slate-400 mx-auto" />
                <p className="text-sm font-medium text-slate-900">
                  Select a thread to view answers or claim a bounty
                </p>
                <p className="text-xs text-slate-500">
                  All peer answers pass a Gemini AI Quality Pre-Check (clarity, accuracy, relevance ≥ 6/10) before publishing.
                </p>
              </div>
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-6">
                <div className="space-y-3 border-b border-slate-100 pb-5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                    <span className="font-mono-tabular font-semibold text-slate-800">
                      {selectedQuestion.courseCode} · {selectedQuestion.university}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedQuestion.bountyCents > 0 ? (
                        <span
                          className={`inline-flex items-center gap-1.5 font-mono-tabular font-semibold ${
                            selectedQuestion.bountyStatus === 'paid'
                              ? 'text-emerald-800'
                              : 'text-amber-800'
                          }`}
                        >
                          <ShieldCheck className="w-4 h-4" />
                          {formatMoney(selectedQuestion.bountyCents, selectedQuestion.currency)} Bounty (
                          {selectedQuestion.bountyStatus})
                        </span>
                      ) : (
                        <span className="font-mono-tabular text-slate-500">
                          Open Q&amp;A (status: {selectedQuestion.bountyStatus})
                        </span>
                      )}

                      {selectedQuestion.bountyStatus === 'paid' &&
                        user?.uid === selectedQuestion.authorId && (
                          <button
                            type="button"
                            onClick={() => void handleReopenPaidPayoutModal(selectedQuestion)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold text-sky-700 bg-sky-50 border border-sky-200 rounded-md hover:bg-sky-100"
                          >
                            <Send className="w-3 h-3" />
                            Payout Webhook
                          </button>
                        )}
                    </div>
                  </div>
                  <h2 className="text-xl font-bold text-slate-900">
                    <InlineFormattedText text={selectedQuestion.title} />
                  </h2>
                  <MarkdownRenderer content={selectedQuestion.bodyMarkdown} />
                  <p className="text-xs text-slate-500">
                    Asked by {selectedQuestion.authorName}
                  </p>
                </div>

                {/* Answers List */}
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold text-slate-900">
                      Peer Answers ({answers.length})
                    </h3>
                    {user?.uid === selectedQuestion.authorId &&
                      selectedQuestion.bountyStatus === 'escrowed' && (
                        <label className="inline-flex items-center gap-2 text-xs text-slate-600">
                          Payout Rail:
                          <select
                            value={payoutProvider}
                            onChange={(e) =>
                              setPayoutProvider(e.target.value as 'reloadly' | 'tremendous')
                            }
                            className="border border-slate-200 rounded-md px-2 py-1 text-xs bg-white text-slate-900"
                          >
                            <option value="reloadly">Reloadly (Airtime / Data / Vouchers)</option>
                            <option value="tremendous">Tremendous (Global Gift Cards)</option>
                          </select>
                        </label>
                      )}
                  </div>

                  {answers.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">
                      No verified peer answers yet. Submit an explanation below to earn quality verification and claim any escrowed bounty.
                    </p>
                  ) : (
                    answers.map((ans) => {
                      const isQuestionAuthor = Boolean(
                        user && user.uid === selectedQuestion.authorId
                      );
                      const isThreadOpen =
                        selectedQuestion.acceptedAnswerId === '' &&
                        selectedQuestion.bountyStatus !== 'paid';
                      const isSelfAuthored = Boolean(user && ans.authorId === user.uid);
                      const displayScore = normalizeDisplayScore(ans.aiQualityScore);
                      const isPassingQuality = displayScore >= 6;

                      return (
                        <div
                          key={ans.id}
                          className={`p-4 border rounded-xl space-y-3 ${
                            ans.isAccepted
                              ? 'border-emerald-300 bg-emerald-50/40'
                              : 'border-slate-200 bg-slate-50/40'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-semibold text-slate-900">{ans.authorName}</span>
                              {isPassingQuality && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
                                  <BadgeCheck className="w-3.5 h-3.5 text-emerald-700" />
                                  Verified Quality · {displayScore}/10
                                </span>
                              )}
                              {ans.isAccepted && (
                                <span className="inline-flex items-center gap-1 font-semibold text-emerald-700">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Accepted Answer
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  user
                                    ? void upvoteCloudAnswer(selectedQuestion.id, ans.id)
                                    : onRequestSignIn()
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-mono-tabular text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                              >
                                <ArrowUp className="w-3 h-3" />
                                {ans.upvotes}
                              </button>

                              {/* Strictly visible ONLY to Question Author, strictly disabled on self-authored answers */}
                              {isQuestionAuthor && isThreadOpen && (
                                <button
                                  type="button"
                                  disabled={isSelfAuthored || acceptingAnswerId === ans.id}
                                  title={
                                    isSelfAuthored
                                      ? 'Anti-collusion check: you cannot accept your own answer.'
                                      : 'Accept this answer and release any escrowed bounty'
                                  }
                                  onClick={() => void handleAcceptAnswer(ans)}
                                  className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                                    isSelfAuthored
                                      ? 'bg-slate-100 text-slate-400 border border-slate-200 cursor-not-allowed'
                                      : 'text-white bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50'
                                  }`}
                                >
                                  {isSelfAuthored && <Lock className="w-3 h-3" />}
                                  {acceptingAnswerId === ans.id
                                    ? 'Releasing...'
                                    : isSelfAuthored
                                    ? 'Accept Answer & Release Bounty (Disabled: Own Answer)'
                                    : selectedQuestion.bountyCents > 0
                                    ? 'Accept Answer & Release Bounty'
                                    : 'Accept Answer'}
                                </button>
                              )}
                            </div>
                          </div>

                          <MarkdownRenderer content={ans.bodyMarkdown} />
                          <p className="text-[11px] text-slate-500">
                            Rubric Evaluation: <InlineFormattedText text={ans.aiFeedback} />
                          </p>
                        </div>
                      );
                    })
                  )}
                </div>

                {/* Submit Answer Form */}
                {selectedQuestion.bountyStatus !== 'paid' &&
                  selectedQuestion.acceptedAnswerId === '' && (
                    <form
                      onSubmit={(e) => void handleSubmitAnswer(e)}
                      className="pt-4 border-t border-slate-100 space-y-3"
                    >
                      <label className="block text-xs font-semibold text-slate-800">
                        Write Your Conceptual Explanation
                      </label>
                      <textarea
                        rows={4}
                        required
                        minLength={10}
                        value={answerBody}
                        onChange={(e) => setAnswerBody(e.target.value)}
                        placeholder="Explain the step-by-step reasoning clearly. Gemini pre-check scores Clarity, Accuracy, and Relevance (1–10) and blocks low-effort answers below 6/10..."
                        className="w-full p-3 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                      />

                      {rubricPreview && (
                        <div
                          className={`p-3.5 rounded-lg border text-xs space-y-1.5 ${
                            rubricPreview.passed
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                              : 'bg-amber-50 border-amber-200 text-amber-950'
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 font-semibold">
                            <span>
                              {rubricPreview.passed
                                ? `Verified Quality (${rubricPreview.aiQualityScore}/10)`
                                : `Revision Needed (${rubricPreview.aiQualityScore}/10 · Minimum 6/10)`}
                            </span>
                            <span className="font-mono-tabular">
                              Clarity {rubricPreview.clarityScore}/10 · Accuracy{' '}
                              {rubricPreview.accuracyScore}/10 · Relevance{' '}
                              {rubricPreview.relevanceScore}/10
                            </span>
                          </div>
                          <p className="leading-relaxed">
                            <InlineFormattedText text={rubricPreview.feedback} />
                          </p>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs text-slate-500">
                          Minimum 6/10 AI quality score required · Anti-collusion enforced
                        </span>
                        <button
                          type="submit"
                          disabled={checkingQuality}
                          className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
                        >
                          {checkingQuality && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {checkingQuality ? 'Checking Answer Quality...' : 'Submit Verified Answer'}
                        </button>
                      </div>
                    </form>
                  )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Ask Question Modal (UC14) */}
      {showAskModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreateQuestion(e)}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Post Course Question</h2>
              <button type="button" onClick={() => setShowAskModal(false)}>
                <X className="w-5 h-5 text-slate-400 hover:text-slate-900" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  University
                </label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={qUniversity}
                  onChange={(e) => setQUniversity(e.target.value)}
                  placeholder="e.g. University of Lagos"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Course Code
                </label>
                <input
                  type="text"
                  required
                  maxLength={24}
                  value={qCourse}
                  onChange={(e) => setQCourse(e.target.value)}
                  placeholder="e.g. CSC-201"
                  className="w-full px-3 py-2 text-sm font-mono-tabular border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            {/* Optional Protected Reward Toggle */}
            <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-slate-900">
                    Protected Reward / Gift Card
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Status:{' '}
                    <span className="font-mono-tabular font-semibold text-slate-700">
                      {attachBounty ? 'Protected Reward' : 'None'}
                    </span>
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={attachBounty}
                  onClick={() => setAttachBounty((v) => !v)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md border transition-colors ${
                    attachBounty
                      ? 'bg-amber-600 border-amber-700 text-white'
                      : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {attachBounty ? 'Reward ON (Protected)' : 'Reward OFF'}
                </button>
              </div>

              {attachBounty && (
                <div className="flex gap-2">
                  <select
                    aria-label="Bounty currency"
                    value={qCurrency}
                    onChange={(e) =>
                      setQCurrency(e.target.value as PreferredCurrency)
                    }
                    className="px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="USD">USD</option>
                    <option value="NGN">NGN</option>
                    <option value="EUR">EUR</option>
                    <option value="GBP">GBP</option>
                  </select>
                  <select
                    aria-label="Bounty amount"
                    value={qBountyCents}
                    onChange={(e) => setQBountyCents(Number(e.target.value))}
                    className="flex-1 px-2.5 py-2 text-xs font-mono-tabular border border-slate-200 rounded-lg bg-white"
                  >
                    <option value={200}>{formatMoney(200, qCurrency)} Bounty</option>
                    <option value={500}>{formatMoney(500, qCurrency)} Bounty</option>
                    <option value={1000}>{formatMoney(1000, qCurrency)} Bounty</option>
                    <option value={2000}>{formatMoney(2000, qCurrency)} Bounty</option>
                  </select>
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Question Title
              </label>
              <input
                type="text"
                required
                minLength={3}
                maxLength={160}
                value={qTitle}
                onChange={(e) => setQTitle(e.target.value)}
                placeholder="e.g. Why does ATP synthase require a proton-motive gradient?"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Details (Markdown supported)
              </label>
              <textarea
                rows={4}
                required
                minLength={5}
                value={qBody}
                onChange={(e) => setQBody(e.target.value)}
                placeholder="Include what you've tried and where the lecture slide explanation gets confusing..."
                className="w-full p-3 text-sm border border-slate-200 rounded-lg"
              />
            </div>

            {attachBounty && (
              <p className="text-xs text-slate-500">
                Escrow summary: {formatMoney(qBountyCents, qCurrency)} reward +{' '}
                <span className="font-mono-tabular">6%</span> ({formatMoney(Math.round(qBountyCents * 0.06), qCurrency)}) platform fulfillment fee (sandbox escrow).
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowAskModal(false)}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={postingQuestion}
                className="px-4 py-2 text-xs font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50"
              >
                {postingQuestion ? 'Posting...' : 'Publish Question'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Payout Confirmation & Firebase Cloud Function Webhook Modal (UC17) */}
      {payoutModalData && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleTriggerPayoutWebhook(e)}
            className="bg-white border border-slate-200 rounded-xl max-w-xl w-full p-6 space-y-5 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
              <div className="space-y-1">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-700">
                  <CheckCircle2 className="w-4 h-4" />
                  Bounty Status Updated: paid
                </span>
                <h2 className="text-lg font-bold text-slate-900">
                  Payout Confirmation &amp; Webhook Dispatch
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setPayoutModalData(null)}
                className="p-1 text-slate-400 hover:text-slate-900"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 p-4 bg-slate-50 border border-slate-200 rounded-lg text-xs">
              <div>
                <p className="text-slate-500">Winner</p>
                <p className="font-semibold text-slate-900 mt-0.5">
                  {payoutModalData.winnerName}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Reward + 6% Fee</p>
                <p className="font-mono-tabular font-semibold text-slate-900 mt-0.5">
                  {formatMoney(payoutModalData.amountCents, payoutModalData.currency)} (+
                  {formatMoney(payoutModalData.platformFeeCents, payoutModalData.currency)})
                </p>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <p className="text-slate-500">Settlement Ref</p>
                <p className="font-mono-tabular font-semibold text-slate-900 mt-0.5 truncate">
                  {payoutModalData.txRef}
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Cloud Function Payout Rail
                </label>
                <select
                  value={webhookProvider}
                  onChange={(e) =>
                    setWebhookProvider(e.target.value as 'reloadly' | 'tremendous')
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="reloadly">Reloadly (Airtime / Data / Vouchers)</option>
                  <option value="tremendous">Tremendous (Global Gift Cards)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Recipient Email or Phone (Optional)
                </label>
                <input
                  type="text"
                  maxLength={160}
                  value={recipientContact}
                  onChange={(e) => setRecipientContact(e.target.value)}
                  placeholder={
                    webhookProvider === 'reloadly'
                      ? '+2348012345678 or email'
                      : 'student@university.edu'
                  }
                  className="w-full px-3 py-2 text-xs border border-slate-200 rounded-lg"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-xs font-medium text-slate-700">
                Firebase Cloud Function Webhook Payload Preview
              </p>
              <pre className="p-3 bg-slate-900 text-slate-100 rounded-lg text-[11px] font-mono-tabular overflow-x-auto leading-relaxed">
                {JSON.stringify(
                  {
                    event: 'bounty.payout.released',
                    txRef: payoutModalData.txRef,
                    questionId: payoutModalData.questionId,
                    provider: webhookProvider,
                    amountCents: payoutModalData.amountCents,
                    currency: payoutModalData.currency,
                    winnerId: payoutModalData.winnerId,
                  },
                  null,
                  2
                )}
              </pre>
            </div>

            {webhookReceipt && (
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 space-y-1">
                <p className="font-semibold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-700" />
                  Webhook Triggered ({webhookReceipt.mode === 'live_webhook' ? 'Live Endpoint' : 'Cloud Function Simulation'} · HTTP {webhookReceipt.statusCode})
                </p>
                <p className="font-mono-tabular text-[11px] truncate opacity-80">
                  Endpoint: {webhookReceipt.endpoint}
                </p>
                {webhookReceipt.message && <p>{webhookReceipt.message}</p>}
              </div>
            )}

            {webhookError && (
              <p className="text-xs font-medium text-red-700 break-words">{webhookError}</p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => setPayoutModalData(null)}
                className="px-4 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Close
              </button>
              <button
                type="submit"
                disabled={triggeringWebhook}
                className="inline-flex items-center gap-1.5 px-4 min-h-[40px] text-xs font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50"
              >
                {triggeringWebhook ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                {triggeringWebhook ? 'Triggering Webhook...' : 'Trigger Payout Webhook'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Payout Receipts if user earned any */}
      {payouts.length > 0 && section === 'bounties' && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900">Your Voucher Payout Receipts</h3>
          <div className="divide-y divide-slate-100">
            {payouts.map((p) => {
              const matchedQuestion = questions.find((q) => q.id === p.questionId);
              const receiptCurrency = matchedQuestion?.currency ?? 'USD';
              return (
                <div key={p.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div className="space-y-0.5">
                    <p className="font-medium text-slate-900">
                      {p.provider === 'reloadly'
                        ? 'Reloadly Airtime / Voucher'
                        : 'Tremendous Digital Gift Card'}
                    </p>
                    <p className="font-mono-tabular text-slate-500 flex items-center gap-1.5">
                      <Copy className="w-3 h-3" />
                      Ref: {p.txRef}
                    </p>
                  </div>
                  <span className="font-mono-tabular font-semibold text-emerald-700">
                    +{formatMoney(p.amountCents, receiptCurrency)} ({p.status})
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
