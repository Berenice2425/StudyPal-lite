import { initializeApp } from 'firebase/app';
import {
  getAuth,
  GoogleAuthProvider,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getFirestore,
  increment,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import type { LocalCard, LocalDeck, LocalQuizQuestion } from './db.ts';

const app = initializeApp(firebaseConfig);
export const db =
  firebaseConfig.firestoreDatabaseId && firebaseConfig.firestoreDatabaseId !== '(default)'
    ? getFirestore(app, firebaseConfig.firestoreDatabaseId)
    : getFirestore(app);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

export type PreferredCurrency = 'USD' | 'NGN' | 'EUR' | 'GBP';

export interface CloudUserProfile {
  displayName: string;
  university: string;
  department: string;
  preferredCurrency: PreferredCurrency;
  proTier: boolean;
  aiCreditsRemaining: number;
  stars: number;
  starsInitialized?: boolean;
  lastPledgedQuestionId?: string;
  lastRewardQuestionId?: string;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface StarLeaderboardEntry {
  uid: string;
  displayName: string;
  university: string;
  stars: number;
  updatedAt?: Timestamp;
}

export interface CloudCardPayload {
  front: string;
  back: string;
  sourcePage: number;
  sourceReference?: string;
  difficultyTag: 'foundational' | 'conceptual' | 'application';
}

export interface CloudQuizPayload {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  sourcePage: number;
  sourceReference?: string;
}

export interface CloudDeck {
  id: string;
  ownerId: string;
  ownerName: string;
  university: string;
  courseCode: string;
  level?: string;
  semester: string;
  title: string;
  markdownNotes: string;
  cards: CloudCardPayload[];
  quiz: CloudQuizPayload[];
  isPublic: boolean;
  upvotes: number;
  cardsCount: number;
  forkedFromId?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface SharedDeck {
  id: string;
  ownerId: string;
  ownerName: string;
  university: string;
  department: string;
  course_code: string;
  level?: string;
  semester: string;
  title: string;
  markdownNotes: string;
  cards: CloudCardPayload[];
  quiz: CloudQuizPayload[];
  permissionGranted?: boolean;
  upvotes: number;
  cardsCount: number;
  forkedFromId?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CloudQuestion {
  id: string;
  authorId: string;
  authorName: string;
  university: string;
  courseCode: string;
  title: string;
  bodyMarkdown: string;
  bountyCents: number;
  star_reward?: number;
  currency: 'USD' | 'NGN' | 'EUR' | 'GBP';
  bountyStatus: 'none' | 'escrowed' | 'paid' | 'refunded';
  acceptedAnswerId: string;
  answersCount: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CloudAnswer {
  id: string;
  questionId: string;
  authorId: string;
  authorName: string;
  bodyMarkdown: string;
  aiQualityScore: number;
  aiFeedback: string;
  upvotes: number;
  isAccepted: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface CloudPayout {
  id: string;
  questionId: string;
  payerId: string;
  winnerId: string;
  winnerName: string;
  provider: 'reloadly' | 'tremendous';
  amountCents: number;
  platformFeeCents: number;
  txRef: string;
  status: 'fulfilled' | 'pending';
  createdAt?: Timestamp;
}

function clampStr(value: string, minLen: number, maxLen: number, fallback: string): string {
  const trimmed = value.trim();
  if (trimmed.length < minLen) return fallback;
  return trimmed.slice(0, maxLen);
}

function sanitizeId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 100);
  return cleaned || `id-${Date.now()}`;
}

let pendingGoogleSignIn: Promise<User> | null = null;
let unauthorizedHostCache: { host: string; unauthorized: boolean; checkedAt: number } | null = null;

function matchesAuthorizedDomain(hostname: string, pattern: string): boolean {
  const host = hostname.toLowerCase();
  const expected = pattern.trim().toLowerCase();
  if (!expected) return false;
  if (host === expected) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(expected)) return host === expected;
  return host.endsWith(`.${expected}`);
}

async function refreshAuthorizedDomainStatus(): Promise<void> {
  if (typeof window === 'undefined') return;
  const host = window.location.hostname;
  if (!host || host === 'localhost' || host === '127.0.0.1') {
    unauthorizedHostCache = { host, unauthorized: false, checkedAt: Date.now() };
    return;
  }
  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/projects?key=${encodeURIComponent(firebaseConfig.apiKey)}`
    );
    if (!res.ok) return;
    const data = (await res.json()) as { authorizedDomains?: unknown };
    if (!Array.isArray(data.authorizedDomains)) return;
    const allowed = data.authorizedDomains.some(
      (d): d is string => typeof d === 'string' && matchesAuthorizedDomain(host, d)
    );
    unauthorizedHostCache = { host, unauthorized: !allowed, checkedAt: Date.now() };
  } catch {
    // Non-fatal: let signInWithPopup validate normally if offline or blocked
  }
}

if (typeof window !== 'undefined') {
  googleProvider.setCustomParameters({ prompt: 'select_account' });
  void refreshAuthorizedDomainStatus();
  window.addEventListener('unhandledrejection', (event) => {
    const msg =
      event.reason instanceof Error
        ? event.reason.message
        : typeof event.reason === 'string'
        ? event.reason
        : '';
    if (msg.includes('Pending promise was never set')) {
      event.preventDefault();
      console.warn('Ignored late Firebase popup cleanup callback:', msg);
    }
  });
}

export async function signInWithGoogle(): Promise<User> {
  if (pendingGoogleSignIn) {
    return pendingGoogleSignIn;
  }

  if (typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (
      unauthorizedHostCache &&
      unauthorizedHostCache.host === host &&
      unauthorizedHostCache.unauthorized &&
      Date.now() - unauthorizedHostCache.checkedAt < 60_000
    ) {
      void refreshAuthorizedDomainStatus();
      throw new Error('auth/unauthorized-domain');
    }
  }

  const run = (async () => {
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      return cred.user;
    } finally {
      pendingGoogleSignIn = null;
    }
  })();

  pendingGoogleSignIn = run;
  return run;
}

export async function signOutUser(): Promise<void> {
  await signOut(auth);
}

export async function ensureUserProfile(
  user: User,
  university = 'Open Campus',
  department = 'General Studies',
  preferredCurrency: PreferredCurrency = 'USD'
): Promise<CloudUserProfile> {
  const path = `users/${user.uid}`;
  const ref = doc(db, 'users', user.uid);
  const lbRef = doc(db, 'star_leaderboard', user.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const existing = snap.data() as Partial<CloudUserProfile>;
      const resolvedDisplayName = existing.displayName || user.displayName || 'Student';
      const resolvedUniversity = existing.university || 'Open Campus';
      let resolvedStars = typeof existing.stars === 'number' ? existing.stars : 0;

      const lbSnap = await getDoc(lbRef);

      if (existing.starsInitialized !== true) {
        resolvedStars = resolvedStars + 100;
        const batch = writeBatch(db);
        batch.update(ref, {
          stars: increment(100),
          starsInitialized: true,
          updatedAt: serverTimestamp(),
        });
        if (lbSnap.exists()) {
          batch.update(lbRef, {
            displayName: clampStr(resolvedDisplayName, 1, 80, 'Student'),
            university: clampStr(resolvedUniversity, 1, 120, 'Open Campus'),
            stars: resolvedStars,
            updatedAt: serverTimestamp(),
          });
        } else {
          batch.set(lbRef, {
            uid: user.uid,
            displayName: clampStr(resolvedDisplayName, 1, 80, 'Student'),
            university: clampStr(resolvedUniversity, 1, 120, 'Open Campus'),
            stars: resolvedStars,
            updatedAt: serverTimestamp(),
          });
        }
        await batch.commit();
      } else if (!lbSnap.exists()) {
        await setDoc(lbRef, {
          uid: user.uid,
          displayName: clampStr(resolvedDisplayName, 1, 80, 'Student'),
          university: clampStr(resolvedUniversity, 1, 120, 'Open Campus'),
          stars: resolvedStars,
          updatedAt: serverTimestamp(),
        });
      }

      return {
        displayName: resolvedDisplayName,
        university: resolvedUniversity,
        department: existing.department || 'General Studies',
        preferredCurrency: existing.preferredCurrency || 'USD',
        proTier: Boolean(existing.proTier),
        aiCreditsRemaining:
          typeof existing.aiCreditsRemaining === 'number' ? existing.aiCreditsRemaining : 50,
        stars: resolvedStars,
        starsInitialized: true,
        createdAt: existing.createdAt as Timestamp,
        updatedAt: existing.updatedAt as Timestamp,
      };
    }

    const cleanName = clampStr(user.displayName || 'Student', 1, 80, 'Student');
    const cleanUni = clampStr(university, 1, 120, 'Open Campus');
    const profilePayload = {
      displayName: cleanName,
      university: cleanUni,
      department: clampStr(department, 1, 100, 'General Studies'),
      preferredCurrency,
      proTier: false,
      aiCreditsRemaining: 50,
      stars: 100,
      starsInitialized: true,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    const batch = writeBatch(db);
    batch.set(ref, profilePayload);
    batch.set(lbRef, {
      uid: user.uid,
      displayName: cleanName,
      university: cleanUni,
      stars: 100,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    const created = await getDoc(ref);
    return created.data() as CloudUserProfile;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeUserProfile(
  uid: string,
  onData: (profile: CloudUserProfile | null) => void,
  onErr?: (err: Error) => void
): Unsubscribe {
  const path = `users/${uid}`;
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const data = snap.data() as Partial<CloudUserProfile>;
      onData({
        displayName: data.displayName || 'Student',
        university: data.university || 'Open Campus',
        department: data.department || 'General Studies',
        preferredCurrency: data.preferredCurrency || 'USD',
        proTier: Boolean(data.proTier),
        aiCreditsRemaining:
          typeof data.aiCreditsRemaining === 'number' ? data.aiCreditsRemaining : 50,
        stars: typeof data.stars === 'number' ? data.stars : 100,
        starsInitialized: Boolean(data.starsInitialized),
        createdAt: data.createdAt as Timestamp,
        updatedAt: data.updatedAt as Timestamp,
      });
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.GET, path);
      } catch (wrapped) {
        onErr?.(wrapped as Error);
      }
    }
  );
}

export function subscribeTopStarHelpers(
  onData: (entries: StarLeaderboardEntry[]) => void,
  onErr?: (err: Error) => void
): Unsubscribe {
  const path = 'star_leaderboard';
  const q = query(
    collection(db, 'star_leaderboard'),
    where('stars', '>=', 0),
    orderBy('stars', 'desc'),
    limit(3)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs.map((d) => d.data() as StarLeaderboardEntry);
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onErr?.(wrapped as Error);
      }
    }
  );
}

export async function updateUserProfile(
  uid: string,
  input: {
    displayName: string;
    university: string;
    department: string;
    preferredCurrency: PreferredCurrency;
  }
): Promise<void> {
  const path = `users/${uid}`;
  const cleanName = clampStr(input.displayName, 1, 80, 'Student');
  const cleanUni = clampStr(input.university, 1, 120, 'Open Campus');
  try {
    const lbRef = doc(db, 'star_leaderboard', uid);
    const lbSnap = await getDoc(lbRef);
    if (lbSnap.exists()) {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', uid), {
        displayName: cleanName,
        university: cleanUni,
        department: clampStr(input.department, 1, 100, 'General Studies'),
        preferredCurrency: input.preferredCurrency,
        updatedAt: serverTimestamp(),
      });
      batch.update(lbRef, {
        displayName: cleanName,
        university: cleanUni,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } else {
      await updateDoc(doc(db, 'users', uid), {
        displayName: cleanName,
        university: cleanUni,
        department: clampStr(input.department, 1, 100, 'General Studies'),
        preferredCurrency: input.preferredCurrency,
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

function buildBoundedDeckArrays(cards: LocalCard[], quiz: LocalQuizQuestion[]) {
  const boundedCards: CloudCardPayload[] = cards.slice(0, 100).map((c) => ({
    front: clampStr(c.front, 1, 500, 'Prompt'),
    back: clampStr(c.back, 1, 1500, 'Answer'),
    sourcePage: Math.max(1, Math.round(c.sourcePage || 1)),
    ...(c.sourceReference ? { sourceReference: c.sourceReference.slice(0, 120) } : {}),
    difficultyTag: c.difficultyTag,
  }));

  const boundedQuiz: CloudQuizPayload[] = quiz.slice(0, 40).map((q) => ({
    question: clampStr(q.question, 1, 600, 'Question'),
    options: q.options.slice(0, 4),
    correctIndex: q.correctIndex,
    explanation: clampStr(q.explanation, 1, 800, 'Explanation'),
    sourcePage: Math.max(1, Math.round(q.sourcePage || 1)),
    ...(q.sourceReference ? { sourceReference: q.sourceReference.slice(0, 120) } : {}),
  }));

  return { boundedCards, boundedQuiz };
}

export async function syncDeckToCloud(
  user: User,
  ownerName: string,
  deck: LocalDeck,
  cards: LocalCard[],
  quiz: LocalQuizQuestion[]
): Promise<string> {
  const deckId = sanitizeId(deck.syncedDeckId || `${user.uid.slice(0, 8)}-${deck.id}`);
  const path = `decks/${deckId}`;
  const ref = doc(db, 'decks', deckId);
  const { boundedCards, boundedQuiz } = buildBoundedDeckArrays(cards, quiz);

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        ownerName: clampStr(ownerName, 1, 80, 'Student'),
        university: clampStr(deck.university, 1, 120, 'Other / General'),
        courseCode: clampStr(deck.courseCode.toUpperCase(), 2, 24, 'GNS 101'),
        ...(deck.level ? { level: clampStr(deck.level, 2, 24, '100 Level') } : {}),
        semester: clampStr(deck.semester, 2, 40, 'First Semester'),
        title: clampStr(deck.title, 1, 140, 'Untitled Deck'),
        markdownNotes: deck.markdownNotes.slice(0, 30000),
        cards: boundedCards,
        quiz: boundedQuiz,
        isPublic: false,
        cardsCount: boundedCards.length,
        updatedAt: serverTimestamp(),
      });
    } else {
      const payload: Record<string, unknown> = {
        ownerId: user.uid,
        ownerName: clampStr(ownerName, 1, 80, 'Student'),
        university: clampStr(deck.university, 1, 120, 'Other / General'),
        courseCode: clampStr(deck.courseCode.toUpperCase(), 2, 24, 'GNS 101'),
        ...(deck.level ? { level: clampStr(deck.level, 2, 24, '100 Level') } : {}),
        semester: clampStr(deck.semester, 2, 40, 'First Semester'),
        title: clampStr(deck.title, 1, 140, 'Untitled Deck'),
        markdownNotes: deck.markdownNotes.slice(0, 30000),
        cards: boundedCards,
        quiz: boundedQuiz,
        isPublic: false,
        upvotes: 0,
        cardsCount: boundedCards.length,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (deck.forkedFromId) {
        payload.forkedFromId = sanitizeId(deck.forkedFromId);
      }
      await setDoc(ref, payload);
    }
    return deckId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function publishDeckToCourseHub(
  user: User,
  ownerName: string,
  department: string,
  deck: LocalDeck,
  cards: LocalCard[],
  quiz: LocalQuizQuestion[],
  permissionGranted = false
): Promise<string> {
  if (!permissionGranted) {
    throw new Error('Please tick the permission checkbox before publishing to the Course Hub.');
  }
  const deckId = sanitizeId(deck.syncedDeckId || `${user.uid.slice(0, 8)}-${deck.id}`);
  const path = `shared_decks/${deckId}`;
  const ref = doc(db, 'shared_decks', deckId);
  const { boundedCards, boundedQuiz } = buildBoundedDeckArrays(cards, quiz);
  const cleanLevel = clampStr(deck.level || '100 Level', 2, 24, '100 Level');
  const cleanSemester = clampStr(deck.semester || 'First Semester', 2, 40, 'First Semester');

  try {
    const existing = await getDoc(ref);
    if (existing.exists()) {
      await updateDoc(ref, {
        ownerName: clampStr(ownerName, 1, 80, 'Student'),
        university: clampStr(deck.university, 1, 120, 'Other / General'),
        department: clampStr(department, 1, 100, 'General Studies'),
        course_code: clampStr(deck.courseCode.toUpperCase(), 2, 24, 'GNS 101'),
        level: cleanLevel,
        semester: cleanSemester,
        title: clampStr(deck.title, 1, 140, 'Untitled Deck'),
        markdownNotes: deck.markdownNotes.slice(0, 30000),
        cards: boundedCards,
        quiz: boundedQuiz,
        permissionGranted: true,
        cardsCount: boundedCards.length,
        updatedAt: serverTimestamp(),
      });
    } else {
      const payload: Record<string, unknown> = {
        ownerId: user.uid,
        ownerName: clampStr(ownerName, 1, 80, 'Student'),
        university: clampStr(deck.university, 1, 120, 'Other / General'),
        department: clampStr(department, 1, 100, 'General Studies'),
        course_code: clampStr(deck.courseCode.toUpperCase(), 2, 24, 'GNS 101'),
        level: cleanLevel,
        semester: cleanSemester,
        title: clampStr(deck.title, 1, 140, 'Untitled Deck'),
        markdownNotes: deck.markdownNotes.slice(0, 30000),
        cards: boundedCards,
        quiz: boundedQuiz,
        permissionGranted: true,
        upvotes: 0,
        cardsCount: boundedCards.length,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      };
      if (deck.forkedFromId) {
        payload.forkedFromId = sanitizeId(deck.forkedFromId);
      }
      await setDoc(ref, payload);
    }
    return deckId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function unpublishDeckFromCourseHub(
  deckId: string,
  uid: string
): Promise<void> {
  const path = `shared_decks/${deckId}`;
  const ref = doc(db, 'shared_decks', deckId);
  try {
    const existing = await getDoc(ref);
    if (!existing.exists()) return;
    if (existing.data()?.ownerId !== uid) {
      throw new Error('Only the author of this study deck can remove it from the Course Hub.');
    }
    await deleteDoc(ref);
  } catch (error) {
    if (error instanceof Error && error.message.includes('Only the author')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeSharedDecks(
  onData: (decks: SharedDeck[]) => void,
  onErr?: (err: Error) => void
): Unsubscribe {
  const path = 'shared_decks';
  const q = query(
    collection(db, 'shared_decks'),
    where('permissionGranted', '==', true),
    limit(60)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<SharedDeck, 'id'>) }))
        .filter((d) => d.permissionGranted === true)
        .sort((a, b) => {
          const upvoteDiff = (b.upvotes ?? 0) - (a.upvotes ?? 0);
          if (upvoteDiff !== 0) return upvoteDiff;
          return (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0);
        });
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onErr?.(wrapped as Error);
      }
    }
  );
}

export async function upvoteSharedDeck(
  deckId: string,
  uid: string
): Promise<'upvoted' | 'already_upvoted'> {
  const path = `shared_decks/${deckId}/upvotes/${uid}`;
  try {
    const upvoteRef = doc(db, 'shared_decks', deckId, 'upvotes', uid);
    const already = await getDoc(upvoteRef);
    if (already.exists()) return 'already_upvoted';

    const batch = writeBatch(db);
    batch.set(upvoteRef, {
      userId: uid,
      createdAt: serverTimestamp(),
    });
    batch.update(doc(db, 'shared_decks', deckId), {
      upvotes: increment(1),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return 'upvoted';
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function fetchUserUpvotedSharedDeckIds(
  deckIds: string[],
  uid: string
): Promise<Set<string>> {
  const result = new Set<string>();
  if (!uid || deckIds.length === 0) return result;
  await Promise.all(
    deckIds.slice(0, 60).map(async (deckId) => {
      try {
        const snap = await getDoc(doc(db, 'shared_decks', deckId, 'upvotes', uid));
        if (snap.exists()) {
          result.add(deckId);
        }
      } catch {
        // Non-fatal check
      }
    })
  );
  return result;
}

export function subscribeQuestions(
  onData: (questions: CloudQuestion[]) => void,
  onErr?: (err: Error) => void
): Unsubscribe {
  const path = 'questions';
  const q = query(
    collection(db, 'questions'),
    where('bountyStatus', 'in', ['none', 'escrowed', 'paid', 'refunded']),
    limit(40)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<CloudQuestion, 'id'>) }))
        .sort((a, b) => {
          const tA = a.createdAt?.toMillis?.() ?? 0;
          const tB = b.createdAt?.toMillis?.() ?? 0;
          return tB - tA;
        });
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onErr?.(wrapped as Error);
      }
    }
  );
}

export function subscribeQuestionAnswers(
  questionId: string,
  onData: (answers: CloudAnswer[]) => void,
  onErr?: (err: Error) => void
): Unsubscribe {
  const path = `questions/${questionId}/answers`;
  const q = query(
    collection(db, 'questions', questionId, 'answers'),
    where('questionId', '==', questionId)
  );
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<CloudAnswer, 'id'>) }))
        .sort((a, b) => (b.aiQualityScore ?? 0) - (a.aiQualityScore ?? 0));
      onData(items);
    },
    (error) => {
      try {
        handleFirestoreError(error, OperationType.LIST, path);
      } catch (wrapped) {
        onErr?.(wrapped as Error);
      }
    }
  );
}

export async function createCloudQuestion(input: {
  user: User;
  authorName: string;
  university: string;
  courseCode: string;
  title: string;
  bodyMarkdown: string;
  starReward: number;
}): Promise<string> {
  const questionId = `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const path = `questions/${questionId}`;
  const starReward = Math.max(0, Math.min(1000, Math.round(input.starReward)));
  const cleanName = clampStr(input.authorName, 1, 80, 'Student');
  const cleanUni = clampStr(input.university, 1, 120, 'Open Campus');

  try {
    if (starReward > 0) {
      const userRef = doc(db, 'users', input.user.uid);
      const userSnap = await getDoc(userRef);
      const currentStars =
        userSnap.exists() && typeof userSnap.data()?.stars === 'number'
          ? (userSnap.data().stars as number)
          : 0;
      if (currentStars < starReward) {
        throw new Error(`You need ${starReward} Study Stars to pledge this reward (your balance is ${currentStars} ⭐).`);
      }

      const lbRef = doc(db, 'star_leaderboard', input.user.uid);
      const lbSnap = await getDoc(lbRef);

      const batch = writeBatch(db);
      batch.set(doc(db, 'questions', questionId), {
        authorId: input.user.uid,
        authorName: cleanName,
        university: cleanUni,
        courseCode: clampStr(input.courseCode.toUpperCase(), 2, 24, 'GEN-101'),
        title: clampStr(input.title, 3, 160, 'Study Question'),
        bodyMarkdown: clampStr(input.bodyMarkdown, 5, 10000, 'Details'),
        bountyCents: 0,
        star_reward: starReward,
        currency: 'USD',
        bountyStatus: 'escrowed',
        acceptedAnswerId: '',
        answersCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.update(userRef, {
        stars: increment(-starReward),
        lastPledgedQuestionId: questionId,
        updatedAt: serverTimestamp(),
      });
      if (lbSnap.exists()) {
        batch.update(lbRef, {
          stars: currentStars - starReward,
          lastPledgedQuestionId: questionId,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(lbRef, {
          uid: input.user.uid,
          displayName: cleanName,
          university: cleanUni,
          stars: currentStars - starReward,
          lastPledgedQuestionId: questionId,
          updatedAt: serverTimestamp(),
        });
      }
      await batch.commit();
    } else {
      await setDoc(doc(db, 'questions', questionId), {
        authorId: input.user.uid,
        authorName: cleanName,
        university: cleanUni,
        courseCode: clampStr(input.courseCode.toUpperCase(), 2, 24, 'GEN-101'),
        title: clampStr(input.title, 3, 160, 'Study Question'),
        bodyMarkdown: clampStr(input.bodyMarkdown, 5, 10000, 'Details'),
        bountyCents: 0,
        star_reward: 0,
        currency: 'USD',
        bountyStatus: 'none',
        acceptedAnswerId: '',
        answersCount: 0,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    return questionId;
  } catch (error) {
    if (error instanceof Error && error.message.includes('Study Stars')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function submitCloudAnswer(input: {
  questionId: string;
  user: User;
  authorName: string;
  bodyMarkdown: string;
  aiQualityScore: number;
  aiFeedback: string;
}): Promise<string> {
  const answerId = `a-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const path = `questions/${input.questionId}/answers/${answerId}`;
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'questions', input.questionId, 'answers', answerId), {
      questionId: input.questionId,
      authorId: input.user.uid,
      authorName: clampStr(input.authorName, 1, 80, 'Student'),
      bodyMarkdown: clampStr(input.bodyMarkdown, 10, 10000, 'Answer details'),
      aiQualityScore: Math.max(0, Math.min(100, Math.round(input.aiQualityScore))),
      aiFeedback: clampStr(input.aiFeedback, 1, 500, 'Verified by rubric check.'),
      upvotes: 0,
      isAccepted: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    batch.update(doc(db, 'questions', input.questionId), {
      answersCount: increment(1),
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
    return answerId;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function upvoteCloudAnswer(questionId: string, answerId: string): Promise<void> {
  const path = `questions/${questionId}/answers/${answerId}`;
  try {
    await updateDoc(doc(db, 'questions', questionId, 'answers', answerId), {
      upvotes: increment(1),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export interface AcceptedPayoutResult {
  questionId: string;
  payerId: string;
  winnerId: string;
  winnerName: string;
  provider: 'reloadly' | 'tremendous';
  amountCents: number;
  platformFeeCents: number;
  currency: PreferredCurrency;
  txRef: string;
  status: 'fulfilled';
}

export async function acceptCloudAnswerWithStars(input: {
  question: CloudQuestion;
  answer: CloudAnswer;
  askerUid: string;
}): Promise<{ awardedStars: number; winnerName: string }> {
  const { question, answer, askerUid } = input;
  const path = `questions/${question.id}`;
  if (answer.authorId === askerUid) {
    throw new Error('You cannot accept your own answer.');
  }

  const starReward = Math.max(0, Math.round(question.star_reward ?? 0));
  const winnerName = clampStr(answer.authorName, 1, 80, 'Student');

  try {
    const lbRef = doc(db, 'star_leaderboard', answer.authorId);
    const lbSnap = starReward > 0 ? await getDoc(lbRef) : null;

    const batch = writeBatch(db);
    batch.update(doc(db, 'questions', question.id, 'answers', answer.id), {
      isAccepted: true,
      updatedAt: serverTimestamp(),
    });

    batch.update(doc(db, 'questions', question.id), {
      acceptedAnswerId: answer.id,
      bountyStatus: 'paid',
      updatedAt: serverTimestamp(),
    });

    if (starReward > 0) {
      batch.update(doc(db, 'users', answer.authorId), {
        stars: increment(starReward),
        lastRewardQuestionId: question.id,
        updatedAt: serverTimestamp(),
      });

      if (lbSnap && lbSnap.exists()) {
        batch.update(lbRef, {
          stars: increment(starReward),
          lastRewardQuestionId: question.id,
          updatedAt: serverTimestamp(),
        });
      } else {
        batch.set(lbRef, {
          uid: answer.authorId,
          displayName: winnerName,
          university: clampStr(question.university, 1, 120, 'Open Campus'),
          stars: starReward,
          lastRewardQuestionId: question.id,
          updatedAt: serverTimestamp(),
        });
      }
    }

    await batch.commit();
    return { awardedStars: starReward, winnerName };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function acceptCloudAnswerWithPayout(input: {
  question: CloudQuestion;
  answer: CloudAnswer;
  payerUid: string;
  provider: 'reloadly' | 'tremendous';
}): Promise<AcceptedPayoutResult | null> {
  const { question, answer, payerUid, provider } = input;
  const path = `questions/${question.id}`;
  if (answer.authorId === payerUid) {
    throw new Error('Anti-collusion check: you cannot accept your own answer.');
  }

  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'questions', question.id, 'answers', answer.id), {
      isAccepted: true,
      updatedAt: serverTimestamp(),
    });

    const isEscrowed = question.bountyStatus === 'escrowed' && question.bountyCents > 0;
    batch.update(doc(db, 'questions', question.id), {
      acceptedAnswerId: answer.id,
      bountyStatus: isEscrowed ? 'paid' : 'none',
      updatedAt: serverTimestamp(),
    });

    let payoutResult: AcceptedPayoutResult | null = null;
    if (isEscrowed) {
      const feeCents = Math.round(question.bountyCents * 0.06);
      const txRef = `${provider.toUpperCase()}-${Date.now().toString(36).toUpperCase()}`;
      const winnerName = clampStr(answer.authorName, 1, 80, 'Student');
      batch.set(doc(db, 'payouts', question.id), {
        questionId: question.id,
        payerId: payerUid,
        winnerId: answer.authorId,
        winnerName,
        provider,
        amountCents: question.bountyCents,
        platformFeeCents: feeCents,
        txRef,
        status: 'fulfilled',
        createdAt: serverTimestamp(),
      });
      payoutResult = {
        questionId: question.id,
        payerId: payerUid,
        winnerId: answer.authorId,
        winnerName,
        provider,
        amountCents: question.bountyCents,
        platformFeeCents: feeCents,
        currency: question.currency,
        txRef,
        status: 'fulfilled',
      };
    }

    await batch.commit();
    return payoutResult;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function getQuestionPayout(questionId: string): Promise<CloudPayout | null> {
  const path = `payouts/${questionId}`;
  try {
    const snap = await getDoc(doc(db, 'payouts', questionId));
    if (!snap.exists()) return null;
    return { id: snap.id, ...(snap.data() as Omit<CloudPayout, 'id'>) };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export function subscribeUserPayouts(
  uid: string,
  onData: (payouts: CloudPayout[]) => void
): Unsubscribe {
  const qWinner = query(
    collection(db, 'payouts'),
    where('winnerId', '==', uid),
    limit(20)
  );
  return onSnapshot(
    qWinner,
    (snap) => {
      const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CloudPayout, 'id'>) }));
      onData(items);
    },
    (error) => {
      console.warn('Payout subscription warning:', error.message);
    }
  );
}
