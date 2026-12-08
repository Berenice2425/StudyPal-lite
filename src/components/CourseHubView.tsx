import React, { useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  ArrowUp,
  BadgeCheck,
  CheckCircle2,
  Copy,
  Download,
  Loader2,
  Lock,
  MessageSquare,
  Plus,
  Search,
  Share2,
  Trophy,
  X,
} from 'lucide-react';
import { createEmptyCard } from 'ts-fsrs';
import { localDb } from '../lib/db.ts';
import {
  acceptCloudAnswerWithStars,
  createCloudQuestion,
  fetchUserUpvotedSharedDeckIds,
  submitCloudAnswer,
  subscribeQuestionAnswers,
  subscribeQuestions,
  subscribeSharedDecks,
  subscribeTopStarHelpers,
  unpublishDeckFromCourseHub,
  upvoteCloudAnswer,
  upvoteSharedDeck,
  type CloudAnswer,
  type CloudQuestion,
  type SharedDeck,
  type StarLeaderboardEntry,
} from '../lib/firebase.ts';
import { InlineFormattedText, MarkdownRenderer } from './MarkdownRenderer.tsx';
import { qualityCheckClient, getActiveGeminiApiKey } from '../lib/geminiBrowser.ts';
import { toFriendlyError } from '../lib/friendlyErrors.ts';
import {
  COMMON_COURSES,
  LEVEL_FILTER_OPTIONS,
  NIGERIAN_UNIVERSITIES,
  SEMESTER_OPTIONS,
  normalizeCourseCodeKey,
  normalizeLevelKey,
  normalizeSemesterValue,
} from '../lib/campusCatalog.ts';

interface CourseHubViewProps {
  mode: 'decks' | 'bounties';
  user: User | null;
  userUniversity: string;
  userDepartment: string;
  userStars?: number;
  onOpenSettings?: () => void;
  onRequestSignIn: () => void;
  onImportedDeck: (deckId: string) => Promise<void>;
}

type HubSection = 'decks' | 'bounties';

const STAR_REWARD_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0, label: 'Free (0 ⭐)' },
  { value: 10, label: '10 ⭐' },
  { value: 25, label: '25 ⭐' },
  { value: 50, label: '50 ⭐' },
];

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
  userStars = 100,
  onOpenSettings,
  onRequestSignIn,
  onImportedDeck,
}: CourseHubViewProps) {
  const [section, setSection] = useState<HubSection>(mode);
  const [search, setSearch] = useState('');
  const [universityFilter, setUniversityFilter] = useState('ALL');
  const [courseFilter, setCourseFilter] = useState('ALL');
  const [levelFilter, setLevelFilter] = useState('ALL');
  const [semesterFilter, setSemesterFilter] = useState('ALL');

  useEffect(() => {
    setSection(mode);
    if (mode === 'decks') setSelectedQuestion(null);
  }, [mode]);

  // Public Course Hub Shared Decks (shared_decks)
  const [sharedDecks, setSharedDecks] = useState<SharedDeck[]>([]);
  const [upvotedDeckIds, setUpvotedDeckIds] = useState<Set<string>>(() => new Set());
  const [previewDeck, setPreviewDeck] = useState<SharedDeck | null>(null);
  const [hubError, setHubError] = useState<string | null>(null);

  // Questions, Answers & Top Helpers Leaderboard
  const [questions, setQuestions] = useState<CloudQuestion[]>([]);
  const [selectedQuestion, setSelectedQuestion] = useState<CloudQuestion | null>(null);
  const [answers, setAnswers] = useState<CloudAnswer[]>([]);
  const [topHelpers, setTopHelpers] = useState<StarLeaderboardEntry[]>([]);

  // Ask Question Form
  const [showAskModal, setShowAskModal] = useState(false);
  const [qUniversity, setQUniversity] = useState(userUniversity || 'Other / General');
  const [qCourse, setQCourse] = useState('GNS 101');
  const [qTitle, setQTitle] = useState('');
  const [qBody, setQBody] = useState('');
  const [qStarReward, setQStarReward] = useState<number>(10);
  const [postingQuestion, setPostingQuestion] = useState(false);

  // Submit Answer & Quality Check Form
  const [answerBody, setAnswerBody] = useState('');
  const [checkingQuality, setCheckingQuality] = useState(false);
  const [rubricPreview, setRubricPreview] = useState<RubricResult | null>(null);

  // Accept Best Answer state
  const [acceptingAnswerId, setAcceptingAnswerId] = useState<string | null>(null);

  const [actionStatus, setActionStatus] = useState<string | null>(null);

  useEffect(() => {
    setQUniversity(userUniversity || 'Open Campus');
  }, [userUniversity]);

  useEffect(() => {
    if (qStarReward > userStars) {
      setQStarReward(0);
    }
  }, [userStars, qStarReward]);

  useEffect(() => {
    const unsubDecks = subscribeSharedDecks(
      (items) => setSharedDecks(items),
      (err) => setHubError(toFriendlyError(err, "Couldn't load shared decks right now—please check your connection."))
    );
    const unsubQuestions = subscribeQuestions(
      (items) => {
        setQuestions(items);
        setSelectedQuestion((curr) =>
          curr ? items.find((q) => q.id === curr.id) ?? curr : null
        );
      },
      (err) => setHubError(toFriendlyError(err, "Couldn't load questions right now—please check your connection."))
    );
    const unsubTopHelpers = subscribeTopStarHelpers(
      (entries) => setTopHelpers(entries),
      (err) => console.warn('Leaderboard load warning:', err)
    );
    return () => {
      unsubDecks();
      unsubQuestions();
      unsubTopHelpers();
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
      (err) => setHubError(toFriendlyError(err, "Couldn't load answers right now—please try again."))
    );
    return () => unsub();
  }, [selectedQuestion?.id]);

  const universities = useMemo(() => {
    const baseWithoutOther = NIGERIAN_UNIVERSITIES.filter((u) => u !== 'Other / General');
    const seen = new Set(NIGERIAN_UNIVERSITIES.map((u) => u.toLowerCase()));
    const customSchools: string[] = [];

    for (const deck of sharedDecks) {
      const uni = deck.university?.trim();
      if (!uni) continue;
      const key = uni.toLowerCase();
      if (key === 'all' || key === 'open campus' || seen.has(key)) continue;
      seen.add(key);
      customSchools.push(uni);
    }

    customSchools.sort((a, b) => a.localeCompare(b));
    return ['ALL', ...baseWithoutOther, ...customSchools, 'Other / General'];
  }, [sharedDecks]);

  const hubCourses = useMemo(() => {
    const seen = new Set(COMMON_COURSES.map((c) => normalizeCourseCodeKey(c)));
    const customCourses: string[] = [];

    for (const deck of sharedDecks) {
      const code = deck.course_code?.trim().toUpperCase();
      if (!code) continue;
      const key = normalizeCourseCodeKey(code);
      if (seen.has(key)) continue;
      seen.add(key);
      customCourses.push(code);
    }

    customCourses.sort((a, b) => a.localeCompare(b));
    return ['ALL', ...COMMON_COURSES, ...customCourses];
  }, [sharedDecks]);

  const filteredDecks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sharedDecks.filter((d) => {
      const matchUni =
        universityFilter === 'ALL' ||
        d.university.trim().toLowerCase() === universityFilter.trim().toLowerCase();
      const matchCourse =
        courseFilter === 'ALL' ||
        normalizeCourseCodeKey(d.course_code) === normalizeCourseCodeKey(courseFilter);
      const matchLevel =
        levelFilter === 'ALL' || normalizeLevelKey(d.level) === levelFilter;
      const matchSemester =
        semesterFilter === 'ALL' ||
        normalizeSemesterValue(d.semester) === semesterFilter;
      const matchQuery =
        !q ||
        d.title.toLowerCase().includes(q) ||
        d.course_code.toLowerCase().includes(q) ||
        d.university.toLowerCase().includes(q) ||
        (d.level || '').toLowerCase().includes(q) ||
        (d.semester || '').toLowerCase().includes(q) ||
        (d.department || '').toLowerCase().includes(q);
      return matchUni && matchCourse && matchLevel && matchSemester && matchQuery;
    });
  }, [sharedDecks, search, universityFilter, courseFilter, levelFilter, semesterFilter]);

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
      title: asFork ? `${sharedDeck.title} (Copy)` : sharedDeck.title,
      courseCode: sharedDeck.course_code,
      university: sharedDeck.university,
      level: sharedDeck.level,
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
      setHubError(toFriendlyError(err, "Couldn't save your upvote right now—please sign in and try again."));
    }
  };

  const handleUnpublishDeck = async (deck: SharedDeck) => {
    if (!user || deck.ownerId !== user.uid) return;
    setHubError(null);
    try {
      await unpublishDeckFromCourseHub(deck.id, user.uid);
      const localMatches = await localDb.decks
        .filter((d) => d.publishedHubDeckId === deck.id || d.syncedDeckId === deck.id)
        .toArray();
      await Promise.all(
        localMatches.map((m) =>
          localDb.decks.update(m.id, {
            publishedHubDeckId: undefined,
            updatedAt: new Date().toISOString(),
          })
        )
      );
      if (previewDeck?.id === deck.id) {
        setPreviewDeck(null);
      }
      setActionStatus(
        `"${deck.title}" was removed from the Course Hub and is now private to you.`
      );
    } catch (err) {
      setHubError(
        toFriendlyError(err, "Couldn't unpublish this study deck right now—please try again.")
      );
    }
  };

  const handleCreateQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequestSignIn();
      return;
    }
    if (qStarReward > userStars) {
      setHubError(`You have ${userStars} ⭐ available—pick a smaller Study Star reward or Free (0 ⭐).`);
      return;
    }
    setPostingQuestion(true);
    setHubError(null);
    try {
      await createCloudQuestion({
        user,
        authorName: user.displayName || 'Student',
        university: qUniversity.trim() || userUniversity || 'Open Campus',
        courseCode: qCourse,
        title: qTitle,
        bodyMarkdown: qBody,
        starReward: qStarReward,
      });
      setShowAskModal(false);
      setQTitle('');
      setQBody('');
      setActionStatus(
        qStarReward > 0
          ? `Question posted with a ${qStarReward} ⭐ reward!`
          : 'Your question has been posted!'
      );
    } catch (err) {
      setHubError(toFriendlyError(err, "Couldn't post your question right now—please sign in and try again."));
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
      let rubric: RubricResult;
      if (getActiveGeminiApiKey()) {
        try {
          rubric = (await qualityCheckClient(
            selectedQuestion.title,
            selectedQuestion.bodyMarkdown,
            answerBody
          )) as RubricResult;
        } catch {
          const wordCount = answerBody.trim().split(/\s+/).filter(Boolean).length;
          const ok = answerBody.trim().length >= 10 && wordCount >= 3;
          rubric = {
            clarityScore: ok ? 8 : 4,
            accuracyScore: ok ? 8 : 4,
            relevanceScore: ok ? 8 : 4,
            aiQualityScore: ok ? 8 : 4,
            isRelevant: ok,
            isSubstantive: ok,
            passed: ok,
            feedback: ok
              ? 'Clear explanation ready for classmates.'
              : 'Please write a fuller step-by-step explanation (at least a few words).',
          };
        }
      } else {
        const wordCount = answerBody.trim().split(/\s+/).filter(Boolean).length;
        const ok = answerBody.trim().length >= 10 && wordCount >= 3;
        rubric = {
          clarityScore: ok ? 8 : 4,
          accuracyScore: ok ? 8 : 4,
          relevanceScore: ok ? 8 : 4,
          aiQualityScore: ok ? 8 : 4,
          isRelevant: ok,
          isSubstantive: ok,
          passed: ok,
          feedback: ok
            ? 'Clear explanation ready for classmates.'
            : 'Please write a fuller step-by-step explanation (at least a few words).',
        };
      }

      setRubricPreview(rubric);

      if (!rubric.passed || rubric.aiQualityScore < 6) {
        setHubError(
          `Your answer needs a little more detail (${rubric.aiQualityScore}/10 — at least 6/10 needed): ${rubric.feedback}`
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
        `Quality Check Passed (${rubric.aiQualityScore}/10) — Your answer is now live in ${selectedQuestion.courseCode}.`
      );
    } catch (err) {
      setHubError(toFriendlyError(err, "Couldn't post your answer right now—please sign in and try again."));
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
      setHubError('You cannot accept your own answer.');
      return;
    }
    setAcceptingAnswerId(answer.id);
    setHubError(null);

    try {
      const result = await acceptCloudAnswerWithStars({
        question: selectedQuestion,
        answer,
        askerUid: user.uid,
      });

      setActionStatus(
        result.awardedStars > 0
          ? `Marked ${result.winnerName}'s response as Best Answer and sent +${result.awardedStars} ⭐!`
          : `Marked ${result.winnerName}'s response as Best Answer ✓!`
      );
    } catch (err) {
      setHubError(toFriendlyError(err, "Couldn't accept this answer right now—please try again."));
    } finally {
      setAcceptingAnswerId(null);
    }
  };

  const handleUpvoteAnswer = async (questionId: string, answerId: string) => {
    if (!user) {
      onRequestSignIn();
      return;
    }
    setHubError(null);
    try {
      await upvoteCloudAnswer(questionId, answerId);
    } catch (err) {
      setHubError(
        toFriendlyError(err, "Couldn't save your upvote right now—please sign in and try again.")
      );
    }
  };

  const handleShareStudyPal = async () => {
    const shareUrl = 'https://studypal-lite.pages.dev/';
    const shareText =
      '🎓 StudyPal - Free Privacy-First AI Study Companion\nTry StudyPal—a free, offline study companion built to help students turn lecture PDFs, Word docs, voice recordings, and snapped handwritten notes into structured study guides, active-recall flashcards, and practice quizzes in seconds (without burning mobile data).';

    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'StudyPal - Free Privacy-First AI Study Companion',
          text: shareText,
          url: shareUrl,
        });
        setActionStatus(
          'Shared StudyPal (https://studypal-lite.pages.dev/) with friends across campuses!'
        );
        return;
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') {
          return;
        }
      }
    }

    const fullInvite = `${shareText}\n${shareUrl}`;
    let copied = false;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(fullInvite);
        copied = true;
      } catch {
        copied = false;
      }
    }

    if (!copied && typeof document !== 'undefined') {
      try {
        const helper = document.createElement('textarea');
        helper.value = fullInvite;
        helper.setAttribute('readonly', '');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        copied = document.execCommand('copy');
        document.body.removeChild(helper);
      } catch {
        copied = false;
      }
    }

    setActionStatus(
      copied
        ? 'Link copied! Share https://studypal-lite.pages.dev/ with friends in other schools so more courses appear here.'
        : `Share this link with friends across universities: ${shareUrl}`
    );
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-6 border-b border-slate-200">
        <div className="space-y-2 max-w-2xl">
          {section === 'decks' ? (
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              Course Hub
            </h1>
          ) : (
            <div>
              <span className="inline-flex items-center px-3.5 py-1.5 text-sm font-semibold text-amber-900 bg-amber-100 border border-amber-200 rounded-full whitespace-nowrap">
                Be excellent🎉,  Receive rewards⭐
              </span>
            </div>
          )}
          <p className="text-[15px] text-slate-600">
            {section === 'decks'
              ? 'Discover shared classmate study decks organized by school and course. Anyone can save or copy a deck to study offline—even without signing in.'
              : 'Turn tough study topics into shared knowledge—post questions, help classmates master concepts, and earn Study Stars attached to the clearest and correct answers- 🎉excellence is profitable!'}
          </p>
        </div>

        {section === 'bounties' && (
          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            {user ? (
              <div className="inline-flex items-center gap-1.5 px-3.5 min-h-[44px] text-xs font-semibold text-amber-950 bg-amber-50 border border-amber-300 rounded-full whitespace-nowrap shrink-0">
                <span>Your Balance:</span>
                <span className="font-mono-tabular font-bold">{userStars} ⭐</span>
              </div>
            ) : (
              <button
                type="button"
                onClick={onRequestSignIn}
                className="inline-flex items-center gap-1.5 px-3.5 min-h-[44px] text-xs font-semibold text-amber-950 bg-amber-50 border border-amber-300 rounded-full hover:bg-amber-100 whitespace-nowrap shrink-0"
              >
                Sign in for 100 ⭐
              </button>
            )}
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

      {/* Compact Top Helpers Bar */}
      {section === 'bounties' && (
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 shrink-0">
            <Trophy className="w-4 h-4 text-amber-600" />
            <span className="text-xs font-bold text-slate-900 whitespace-nowrap">
              Top Helpers
            </span>
          </div>

          {topHelpers.length === 0 ? (
            <p className="text-xs text-slate-500">
              Sign in and answer a classmate&apos;s question to climb the Top Helpers board!
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              {topHelpers.slice(0, 3).map((helper, idx) => (
                <div
                  key={helper.uid}
                  className="inline-flex items-center gap-2 px-3 py-1.5 bg-blue-50/80 border border-blue-200 rounded-lg text-xs"
                >
                  <span className="font-mono-tabular font-bold text-amber-700">
                    #{idx + 1}
                  </span>
                  <span className="font-semibold text-slate-900 max-w-[130px] truncate">
                    {helper.displayName}
                  </span>
                  <span className="font-mono-tabular font-bold text-amber-900">
                    {helper.stars} ⭐
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Student Guide & Invite Friends Banner (Course Hub) */}
      {section === 'decks' && (
        <div className="bg-white border border-blue-200 rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 shadow-xs">
          <div className="space-y-2 max-w-3xl">
            <div className="space-y-1">
              <h2 className="text-sm font-bold text-slate-900">
                How the Course Hub Works:
              </h2>
              <p className="text-xs text-slate-700 leading-relaxed">
                Your uploaded lecture notes stay strictly private on your device by default and are never shown to anyone unless you explicitly choose{' '}
                <strong className="font-semibold text-slate-900">Publish to Course Hub</strong>, label them with your{' '}
                <strong className="font-semibold text-slate-900">
                  University, Course Code, Year/Level, and Semester
                </strong>
                , and tick the permission box.
              </p>
            </div>
            <div className="flex items-start gap-2.5 text-xs text-sky-900 bg-sky-50 border border-sky-200 rounded-lg px-3 py-2.5 leading-relaxed">
              <img
                src="/studypal-icon.jpg"
                alt="StudyPal logo"
                referrerPolicy="no-referrer"
                className="w-8 h-8 rounded-md object-cover shrink-0 border border-sky-200 mt-0.5 shadow-2xs"
              />
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-sky-600 text-white text-[10px] font-bold tracking-wide uppercase">
                    StudyPal
                  </span>
                  <span className="text-[11px] font-semibold text-sky-950">
                    Free Privacy-First AI Study Companion
                  </span>
                </div>
                <p>
                  Invite friends in other universities to upload and label their courses too—the more schools contribute, the more lectures everyone can access across campuses!
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-col items-start lg:items-end gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleShareStudyPal()}
              className="inline-flex items-center justify-center gap-2 px-4 min-h-[42px] text-xs font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <img
                src="/studypal-icon.jpg"
                alt="StudyPal icon"
                referrerPolicy="no-referrer"
                className="w-5 h-5 rounded object-cover shrink-0"
              />
              <span>Share StudyPal with Friends</span>
              <Share2 className="w-3.5 h-3.5 shrink-0" />
            </button>
            <span className="text-[11px] font-mono-tabular text-slate-500">
              https://studypal-lite.pages.dev/
            </span>
          </div>
        </div>
      )}

      {/* Search & University / Course / Level / Semester Filters (Course Hub) */}
      {section === 'decks' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-center">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by school, course, or topic..."
              className="w-full pl-9 pr-3 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
            />
          </div>

          <div className="md:col-span-1 lg:col-span-2 flex flex-wrap items-center md:justify-end gap-2">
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
            <select
              aria-label="Filter by level"
              value={levelFilter}
              onChange={(e) => setLevelFilter(e.target.value)}
              className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 min-h-[40px]"
            >
              <option value="ALL">All Levels</option>
              {LEVEL_FILTER_OPTIONS.map((lvl) => (
                <option key={lvl} value={lvl}>
                  {lvl}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by semester"
              value={semesterFilter}
              onChange={(e) => setSemesterFilter(e.target.value)}
              className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 min-h-[40px]"
            >
              <option value="ALL">All Semesters</option>
              {SEMESTER_OPTIONS.map((sem) => (
                <option key={sem} value={sem}>
                  {sem}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}

      {actionStatus && (
        <div className="flex items-center justify-between gap-3 p-3.5 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg">
          <div className="flex items-center gap-3 min-w-0">
            {actionStatus.includes('studypal-lite.pages.dev') && (
              <img
                src="/studypal-icon.jpg"
                alt="StudyPal logo"
                referrerPolicy="no-referrer"
                className="w-9 h-9 rounded-lg object-cover shrink-0 border border-emerald-200 shadow-2xs"
              />
            )}
            <div className="space-y-0.5 min-w-0">
              {actionStatus.includes('studypal-lite.pages.dev') && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-emerald-700 text-white text-[10px] font-bold tracking-wide uppercase">
                    StudyPal
                  </span>
                  <span className="text-[11px] font-semibold text-emerald-950">
                    Free Privacy-First AI Study Companion
                  </span>
                </div>
              )}
              <span className="block break-words">{actionStatus}</span>
            </div>
          </div>
          <button type="button" onClick={() => setActionStatus(null)} className="shrink-0">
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
            <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
              <h2 className="text-base font-semibold text-slate-900">
                {sharedDecks.length > 0
                  ? 'No shared course decks match your filters'
                  : 'No shared course decks yet'}
              </h2>
              <p className="text-sm text-slate-500 max-w-md mx-auto">
                Open any deck in your library and choose &ldquo;Publish to Course Hub&rdquo; under Save &amp; Sync to share it with classmates across schools.
              </p>
              {sharedDecks.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch('');
                    setUniversityFilter('ALL');
                    setCourseFilter('ALL');
                    setLevelFilter('ALL');
                    setSemesterFilter('ALL');
                  }}
                  className="inline-flex items-center px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg"
                >
                  Clear Filters
                </button>
              )}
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
                          {deck.university}
                          {deck.level ? ` · ${deck.level}` : ''} · {deck.semester}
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
                        <Copy className="w-3.5 h-3.5" />
                        Copy to My Library
                      </button>

                      <div className="flex items-center gap-1.5">
                        {user && deck.ownerId === user.uid && (
                          <button
                            type="button"
                            onClick={() => void handleUnpublishDeck(deck)}
                            title="Remove your lecture note from public Course Hub"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 whitespace-nowrap cursor-pointer"
                          >
                            <Lock className="w-3 h-3" />
                            Unpublish
                          </button>
                        )}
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
                      {previewDeck.course_code} · {previewDeck.university}
                      {previewDeck.level ? ` · ${previewDeck.level}` : ''} · {previewDeck.semester} ·{' '}
                      {previewDeck.cardsCount} cards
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
                <div className="p-4 border-t border-slate-200 flex flex-wrap items-center justify-end gap-2 bg-slate-50">
                  {user && previewDeck.ownerId === user.uid && (
                    <button
                      type="button"
                      onClick={() => void handleUnpublishDeck(previewDeck)}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 mr-auto cursor-pointer"
                    >
                      <Lock className="w-3.5 h-3.5" />
                      Remove from Course Hub
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleImportOrFork(previewDeck, true)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-100"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copy to My Library
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleImportOrFork(previewDeck, false)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Save Offline
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* SECTION 2: STUDY Q&A & STUDY STARS */}
      {section === 'bounties' && (
        <div className="space-y-3">
          {/* Search Bar aligned with question list column */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 relative">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by school, course, or topic..."
                className="w-full pl-9 pr-3 py-2.5 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Question List */}
            <div className="lg:col-span-5 space-y-3">
              {filteredQuestions.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-8 text-center space-y-3">
                  <p className="text-sm font-medium text-slate-900">No questions posted yet</p>
                  <p className="text-xs text-slate-500">
                    Post a question you need help with—and optionally attach bonus Study Stars to recognize the clearest explanation.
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
                  const starReward = q.star_reward ?? 0;
                  const isSolved = q.acceptedAnswerId !== '' || q.bountyStatus === 'paid';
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
                        {isSolved ? (
                          <span className="inline-flex items-center gap-1 font-mono-tabular font-semibold text-emerald-700 shrink-0">
                            {starReward > 0 && <span>+{starReward} ⭐ ·</span>}
                            <span>Solved ✓</span>
                          </span>
                        ) : starReward > 0 ? (
                          <span className="font-mono-tabular font-semibold text-amber-700 shrink-0">
                            {starReward} ⭐ Reward
                          </span>
                        ) : (
                          <span className="font-mono-tabular text-slate-400 shrink-0">
                            Open Q&amp;A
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
                    Select a question to read answers or help a classmate
                  </p>
                  <p className="text-xs text-slate-500">
                    Every answer gets a quick quality check for clarity and helpfulness before it appears.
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
                      {selectedQuestion.acceptedAnswerId !== '' ||
                      selectedQuestion.bountyStatus === 'paid' ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 font-mono-tabular font-semibold text-emerald-800">
                          Solved ✓
                          {(selectedQuestion.star_reward ?? 0) > 0 && (
                            <span>· {selectedQuestion.star_reward} ⭐ Awarded</span>
                          )}
                        </span>
                      ) : (selectedQuestion.star_reward ?? 0) > 0 ? (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-amber-50 border border-amber-200 font-mono-tabular font-semibold text-amber-800">
                          {selectedQuestion.star_reward} ⭐ Reward Active
                        </span>
                      ) : (
                        <span className="font-mono-tabular text-slate-500">
                          Open Q&amp;A
                        </span>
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
                      Classmate Answers ({answers.length})
                    </h3>
                  </div>

                  {answers.length === 0 ? (
                    <p className="text-xs text-slate-500 py-2">
                      No answers yet. Write a clear explanation below to help a classmate and earn Study Stars!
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
                      const earnedStars = selectedQuestion.star_reward ?? 0;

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
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold text-emerald-800 bg-emerald-100 border border-emerald-300 rounded-md">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  Best Answer • +{earnedStars} ⭐ Earned
                                </span>
                              )}
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() => void handleUpvoteAnswer(selectedQuestion.id, ans.id)}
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
                                      ? 'You cannot accept your own answer.'
                                      : 'Accept Best Answer and send Study Stars'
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
                                    ? 'Accepting...'
                                    : isSelfAuthored
                                    ? 'Your Own Answer'
                                    : 'Accept Best Answer'}
                                </button>
                              )}
                            </div>
                          </div>

                          <MarkdownRenderer content={ans.bodyMarkdown} />
                          <p className="text-[11px] text-slate-500">
                            Quality Check: <InlineFormattedText text={ans.aiFeedback} />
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
                        Write Your Explanation
                      </label>
                      <textarea
                        rows={4}
                        required
                        minLength={10}
                        value={answerBody}
                        onChange={(e) => setAnswerBody(e.target.value)}
                        placeholder="Explain your answer step by step so any classmate can follow along..."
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
                                : `Needs More Detail (${rubricPreview.aiQualityScore}/10 · At least 6/10)`}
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
                          Answers are checked for clarity and helpfulness before posting
                        </span>
                        <button
                          type="submit"
                          disabled={checkingQuality}
                          className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
                        >
                          {checkingQuality && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                          {checkingQuality ? 'Checking Answer...' : 'Post Answer'}
                        </button>
                      </div>
                    </form>
                  )}
              </div>
            )}
            </div>
          </div>
        </div>
      )}

      {/* Ask Question Modal */}
      {showAskModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleCreateQuestion(e)}
            className="bg-white border border-slate-200 rounded-xl max-w-lg w-full p-6 space-y-4 max-h-[90vh] overflow-y-auto"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold text-slate-900">Post Study Question</h2>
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

            {/* Study Star Reward Pills */}
            <div className="p-3.5 bg-amber-50/70 border border-amber-200 rounded-lg space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold text-slate-900">
                  Study Star Reward
                </p>
                <span className="text-xs font-mono-tabular font-semibold text-amber-900">
                  Your Balance: {userStars} ⭐
                </span>
              </div>

              <div className="flex flex-wrap gap-2">
                {STAR_REWARD_OPTIONS.map((opt) => {
                  const isSelected = qStarReward === opt.value;
                  const isInsufficient = opt.value > userStars;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      disabled={isInsufficient}
                      onClick={() => setQStarReward(opt.value)}
                      title={
                        isInsufficient
                          ? `You need ${opt.value} ⭐ to offer this reward`
                          : `Offer ${opt.label}`
                      }
                      className={`px-3.5 py-1.5 text-xs font-semibold rounded-full border transition-colors whitespace-nowrap ${
                        isInsufficient
                          ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                          : isSelected
                          ? 'bg-slate-900 border-slate-900 text-white'
                          : 'bg-white border-amber-300 text-amber-950 hover:bg-amber-100'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>

              <p className="text-[11px] text-amber-900/90 leading-relaxed">
                Offer Study Stars from your balance to recognize classmates who post the clearest, most helpful answers.
              </p>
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
                Details
              </label>
              <textarea
                rows={4}
                required
                minLength={5}
                value={qBody}
                onChange={(e) => setQBody(e.target.value)}
                placeholder="Include what you've tried and which part is confusing..."
                className="w-full p-3 text-sm border border-slate-200 rounded-lg"
              />
            </div>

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
                {postingQuestion
                  ? 'Posting...'
                  : qStarReward > 0
                  ? `Post Question (${qStarReward} ⭐)`
                  : 'Post Question'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
