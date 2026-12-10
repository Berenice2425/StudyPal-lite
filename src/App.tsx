import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  FileUp,
  Globe,
  HardDrive,
  Layers,
  LogOut,
  Settings,
  Star,
  WifiOff,
  X,
} from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { LibraryView } from './components/LibraryView.tsx';
import {
  ensureStarterDecks,
  localDb,
  type LocalCard,
  type LocalDeck,
  type LocalQuizQuestion,
} from './lib/db.ts';
import {
  auth,
  ensureUserProfile,
  signInWithGoogle,
  signOutUser,
  subscribeUserProfile,
  type CloudUserProfile,
} from './lib/firebase.ts';

import { toFriendlyError } from './lib/friendlyErrors.ts';
import { getActiveGeminiApiKey } from './lib/geminiBrowser.ts';

// Heavy screens load on demand: the PDF reader, Course Hub and study workspace are not needed
// to open the app, and students on mobile data should not download them up front.
const IngestView = lazy(() => import('./components/IngestView.tsx').then((m) => ({ default: m.IngestView })));
const StudyWorkspace = lazy(() => import('./components/StudyWorkspace.tsx').then((m) => ({ default: m.StudyWorkspace })));
const CourseHubView = lazy(() => import('./components/CourseHubView.tsx').then((m) => ({ default: m.CourseHubView })));
const OwnershipView = lazy(() => import('./components/OwnershipView.tsx').then((m) => ({ default: m.OwnershipView })));
const SettingsModal = lazy(() => import('./components/SettingsModal.tsx').then((m) => ({ default: m.SettingsModal })));
const ScreenLoading = () => <div className="h-44 bg-white border border-slate-200 rounded-xl animate-pulse" aria-label="Loading" />;

type PrimaryTab = 'study-kit' | 'decks-notes' | 'course-hub' | 'qa-bounties';

const NAV_ITEMS: Array<{
  id: PrimaryTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'study-kit', label: 'Study Kit', shortLabel: 'Study Kit', icon: FileUp },
  { id: 'decks-notes', label: 'Decks & Notes', shortLabel: 'Decks', icon: Layers },
  { id: 'course-hub', label: 'Course Hub', shortLabel: 'Course Hub', icon: Globe },
  { id: 'qa-bounties', label: 'Q&A / Bounties', shortLabel: 'Q&A / Bounties', icon: Star },
];

function StudyPalShell() {
  const [activeTab, setActiveTab] = useState<PrimaryTab>('decks-notes');
  const [activeDeckId, setActiveDeckId] = useState<string | null>(null);
  const [showVaultModal, setShowVaultModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [hasApiKey, setHasApiKey] = useState(() => Boolean(getActiveGeminiApiKey()));

  useEffect(() => {
    const syncApiKey = () => {
      setHasApiKey(Boolean(getActiveGeminiApiKey()));
    };
    window.addEventListener('studypal_api_key_updated', syncApiKey);
    window.addEventListener('storage', syncApiKey);
    return () => {
      window.removeEventListener('studypal_api_key_updated', syncApiKey);
      window.removeEventListener('storage', syncApiKey);
    };
  }, []);

  // Offline-first toggle persisted locally in browser storage
  const [offlineMode, setOfflineMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studypal_offline_mode') === 'true';
    } catch {
      return false;
    }
  });

  // Local-first IndexedDB state
  const [decks, setDecks] = useState<LocalDeck[]>([]);
  const [cards, setCards] = useState<LocalCard[]>([]);
  const [quizzes, setQuizzes] = useState<LocalQuizQuestion[]>([]);
  const [loadingLocal, setLoadingLocal] = useState(true);

  // Firebase Auth state
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<CloudUserProfile | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const toggleOfflineMode = () => {
    setOfflineMode((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('studypal_offline_mode', String(next));
      } catch {
        // Ignore storage quota errors
      }
      return next;
    });
  };

  const refreshLocalDb = useCallback(async () => {
    const [allDecks, allCards, allQuizzes] = await Promise.all([
      localDb.decks.orderBy('updatedAt').reverse().toArray(),
      localDb.cards.toArray(),
      localDb.quizzes.toArray(),
    ]);
    setDecks(allDecks);
    setCards(allCards);
    setQuizzes(allQuizzes);
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      await ensureStarterDecks();
      if (mounted) {
        await refreshLocalDb();
        setLoadingLocal(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [refreshLocalDb]);

  useEffect(() => {
    let active = true;
    let authSeq = 0;
    let unsubProfile: (() => void) | null = null;
    const unsubAuth = onAuthStateChanged(auth, async (nextUser) => {
      const seq = ++authSeq;
      if (unsubProfile) {
        unsubProfile();
        unsubProfile = null;
      }
      setUser(nextUser);
      if (nextUser) {
        setAuthError(null);
        try {
          const p = await ensureUserProfile(nextUser);
          if (!active || seq !== authSeq) return;
          setProfile(p);
          unsubProfile = subscribeUserProfile(
            nextUser.uid,
            (liveProfile) => {
              if (active && seq === authSeq && liveProfile) setProfile(liveProfile);
            },
            (err) => {
              console.warn('Profile live sync warning:', err);
            }
          );
        } catch (err) {
          console.error('Failed to ensure profile:', err);
        }
      } else {
        setProfile(null);
      }
    });
    return () => {
      active = false;
      authSeq++;
      unsubAuth();
      if (unsubProfile) unsubProfile();
    };
  }, []);

  const handleSignIn = async () => {
    if (signingIn) return;
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(toFriendlyError(err, 'Sign-in was cancelled. Please try again.'));
    } finally {
      setSigningIn(false);
    }
  };

  const handleSignOut = async () => {
    try {
      await signOutUser();
    } catch (err) {
      setAuthError(toFriendlyError(err, 'Could not sign out right now—please try again.'));
    }
  };

  const handleDeleteDeck = async (deckId: string) => {
    try {
      await localDb.transaction(
        'rw',
        localDb.decks,
        localDb.cards,
        localDb.quizzes,
        localDb.reviewLogs,
        async () => {
          await localDb.decks.delete(deckId);
          await localDb.cards.where('deckId').equals(deckId).delete();
          await localDb.quizzes.where('deckId').equals(deckId).delete();
          await localDb.reviewLogs.where('deckId').equals(deckId).delete();
        }
      );
      if (activeDeckId === deckId) setActiveDeckId(null);
      await refreshLocalDb();
    } catch (err) {
      setAuthError(toFriendlyError(err, 'Could not delete that deck right now—please try again.'));
    }
  };

  const selectTab = (tab: PrimaryTab) => {
    setActiveDeckId(null);
    setActiveTab(tab);
  };

  const activeDeck = decks.find((d) => d.id === activeDeckId) ?? null;
  const activeDeckCards = activeDeck
    ? cards.filter((c) => c.deckId === activeDeck.id)
    : [];
  const activeDeckQuizzes = activeDeck
    ? quizzes.filter((q) => q.deckId === activeDeck.id)
    : [];

  return (
    <div className="min-h-screen bg-blue-100 text-slate-900 flex flex-col md:flex-row">
      {/* Desktop Sidebar (240px) */}
      <aside className="hidden md:flex md:flex-col md:w-60 md:shrink-0 bg-blue-50 border-r border-blue-200/80 sticky top-0 h-screen justify-between">
        <div className="p-5 space-y-8">
          <button
            type="button"
            onClick={() => selectTab('decks-notes')}
            className="inline-flex items-center gap-2.5 text-xl font-bold tracking-tight text-slate-900 text-left whitespace-nowrap cursor-pointer"
          >
            <img
              src="/studypal-icon.jpg"
              alt="StudyPal icon"
              referrerPolicy="no-referrer"
              className="w-8 h-8 rounded-lg object-cover shrink-0 shadow-xs"
            />
            <span>StudyPal</span>
          </button>

          <nav aria-label="Primary Navigation" className="space-y-1.5">
            {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
              const isActive = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => selectTab(id)}
                  className={`w-full min-h-[44px] flex items-center gap-3 px-3.5 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                    isActive
                      ? 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-blue-100/80 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="p-4 border-t border-blue-200/80 space-y-3">
          <button
            type="button"
            onClick={() => setShowVaultModal(true)}
            className="w-full min-h-[40px] flex items-center gap-2.5 px-3 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-blue-100/80 rounded-lg transition-colors"
          >
            <HardDrive className="w-4 h-4 shrink-0" />
            <span>Campus Profile &amp; Backup</span>
          </button>
          <p className="px-3 text-[11px] text-slate-500">
            Saved Privately on This Device
          </p>
          <p className="px-3 text-[11px] text-slate-500">
            &copy; 2026 StudyPal. All rights reserved.
          </p>
        </div>
      </aside>

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 pb-20 md:pb-0">
        {/* Top Bar (Scrolls on mobile to respect 15% sticky cap; sticky on desktop) */}
        <header className="bg-blue-50/95 backdrop-blur-xs border-b border-blue-200/80 md:sticky md:top-0 z-30">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
            {/* Mobile Wordmark / Desktop Context */}
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => selectTab('decks-notes')}
                className="md:hidden inline-flex items-center gap-2 text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
              >
                <img
                  src="/studypal-icon.jpg"
                  alt="StudyPal icon"
                  referrerPolicy="no-referrer"
                  className="w-7 h-7 rounded-md object-cover shrink-0 shadow-xs"
                />
                <span>StudyPal</span>
              </button>
              <span className="hidden md:inline text-sm font-medium text-slate-600 truncate">
                {activeDeck
                  ? `Decks & Notes / ${activeDeck.courseCode}`
                  : NAV_ITEMS.find((i) => i.id === activeTab)?.label}
              </span>
            </div>

            {/* Right Controls: Offline Study Toggle + Google Sign-In */}
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                type="button"
                onClick={offlineMode ? toggleOfflineMode : hasApiKey ? toggleOfflineMode : () => setShowSettingsModal(true)}
                aria-pressed={offlineMode}
                title={offlineMode ? 'Offline Only mode active' : hasApiKey ? 'AI Ready with your saved key' : 'Click to add a free AI key'}
                className={`inline-flex items-center gap-1.5 px-3 min-h-[40px] text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 ${
                  offlineMode
                    ? 'bg-amber-50 border-amber-300 text-amber-900'
                    : hasApiKey
                    ? 'bg-emerald-50 border-emerald-300 text-emerald-900'
                    : 'bg-sky-50 border-sky-300 text-sky-900 hover:bg-sky-100 cursor-pointer animate-pulse'
                }`}
              >
                {offlineMode && <WifiOff className="w-3.5 h-3.5" />}
                <span>
                  {offlineMode
                    ? 'Offline Only'
                    : hasApiKey
                    ? 'AI Ready ✨'
                    : 'Setup Free AI'}
                </span>
              </button>

              <button
                type="button"
                onClick={() => setShowVaultModal(true)}
                aria-label="Open campus profile and backup"
                className="md:hidden min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-700 bg-white/70 border border-blue-200 rounded-lg hover:bg-blue-100/80"
              >
                <HardDrive className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setShowSettingsModal(true)}
                aria-label="Open app settings and AI key"
                title="Settings & AI Key"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-700 bg-white/70 border border-blue-200 rounded-lg hover:bg-blue-100/80 transition-colors"
              >
                <Settings className="w-4 h-4" />
              </button>

              {user ? (
                <button
                  type="button"
                  onClick={() => void handleSignOut()}
                  title="Sign out"
                  className="inline-flex items-center gap-2 px-3.5 min-h-[40px] text-xs font-medium text-slate-800 bg-blue-100/80 rounded-lg hover:bg-blue-200/70 transition-colors whitespace-nowrap shrink-0"
                >
                  <span className="max-w-[100px] sm:max-w-[140px] truncate">
                    {user.displayName || user.email || 'Account'}
                  </span>
                  <LogOut className="w-3.5 h-3.5 text-slate-600" />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={signingIn}
                  onClick={() => void handleSignIn()}
                  className="px-3.5 min-h-[40px] text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-60 disabled:cursor-wait transition-colors whitespace-nowrap shrink-0"
                >
                  {signingIn ? 'Signing in...' : 'Sign In with Google'}
                </button>
              )}
            </div>
          </div>
        </header>

        {authError && (
          <div className="bg-red-50 border-b border-red-200 px-4 py-2.5 text-xs text-red-800 flex items-center justify-center gap-3">
            <span>{authError}</span>
            <button
              type="button"
              onClick={() => setAuthError(null)}
              aria-label="Dismiss sign-in message"
              className="text-red-700 hover:text-red-900 p-0.5 rounded"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {/* Active Workspace Viewport */}
        <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8">
          <Suspense fallback={<ScreenLoading />}>
          {loadingLocal ? (
            <div className="space-y-4">
              <div className="h-8 w-56 bg-slate-200 rounded animate-pulse" />
              <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
                {[1, 2, 3].map((n) => (
                  <div
                    key={n}
                    className="h-44 bg-white border border-slate-200 rounded-xl animate-pulse"
                  />
                ))}
              </div>
            </div>
          ) : activeTab === 'study-kit' ? (
            <IngestView
              defaultUniversity={profile?.university || 'Open Campus'}
              offlineMode={offlineMode}
              hasApiKey={hasApiKey}
              onOpenSettings={() => setShowSettingsModal(true)}
              onDeckCreated={async (newId) => {
                await refreshLocalDb();
                setActiveDeckId(newId);
                setActiveTab('decks-notes');
              }}
            />
          ) : activeTab === 'decks-notes' ? (
            activeDeck ? (
              <StudyWorkspace
                deck={activeDeck}
                cards={activeDeckCards}
                quizzes={activeDeckQuizzes}
                user={user}
                userUniversity={profile?.university || 'Open Campus'}
                userDepartment={profile?.department || 'General Studies'}
                onBack={() => setActiveDeckId(null)}
                onRefresh={refreshLocalDb}
                onRequestSignIn={() => void handleSignIn()}
                onOpenSettings={() => setShowSettingsModal(true)}
                onImportedDeck={async (newId) => {
                  await refreshLocalDb();
                  setActiveDeckId(newId);
                }}
              />
            ) : (
              <LibraryView
                decks={decks}
                cards={cards}
                quizzes={quizzes}
                onOpenDeck={(id) => setActiveDeckId(id)}
                onGoIngest={() => setActiveTab('study-kit')}
                onDeleteDeck={(id) => void handleDeleteDeck(id)}
                onImportedDecks={async (ids) => {
                  await refreshLocalDb();
                  if (ids.length === 1) {
                    setActiveDeckId(ids[0]);
                  }
                }}
              />
            )
          ) : activeTab === 'course-hub' ? (
            <CourseHubView
              mode="decks"
              user={user}
              userUniversity={profile?.university || 'Open Campus'}
              userDepartment={profile?.department || 'General Studies'}
              userStars={profile?.stars ?? 100}
              onOpenSettings={() => setShowSettingsModal(true)}
              onRequestSignIn={() => void handleSignIn()}
              onImportedDeck={async (newId) => {
                await refreshLocalDb();
                setActiveDeckId(newId);
                setActiveTab('decks-notes');
              }}
            />
          ) : (
            <CourseHubView
              mode="bounties"
              user={user}
              userUniversity={profile?.university || 'Open Campus'}
              userDepartment={profile?.department || 'General Studies'}
              userStars={profile?.stars ?? 100}
              onOpenSettings={() => setShowSettingsModal(true)}
              onRequestSignIn={() => void handleSignIn()}
              onImportedDeck={async (newId) => {
                await refreshLocalDb();
                setActiveDeckId(newId);
                setActiveTab('decks-notes');
              }}
            />
          )}
          </Suspense>
        </main>
      </div>

      {/* Mobile Fixed Bottom Navigation (4 Tabs, 64px high < 15% cap) */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-40 h-16 bg-blue-50/95 backdrop-blur-md border-t border-blue-200/80 grid grid-cols-4 items-center px-1"
      >
        {NAV_ITEMS.map(({ id, shortLabel, icon: Icon }) => {
          const isActive = activeTab === id;
          return (
            <button
              key={id}
              type="button"
              onClick={() => selectTab(id)}
              className={`min-h-[44px] flex flex-col items-center justify-center gap-1 rounded-lg transition-colors ${
                isActive ? 'text-sky-700 font-semibold' : 'text-slate-500 hover:text-slate-900'
              }`}
            >
              <Icon className="w-5 h-5" />
              <span className="text-[11px] leading-none whitespace-nowrap">{shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Data Ownership & Campus Profile Modal */}
      {showVaultModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4">
          <div className="bg-blue-100 border border-blue-200 rounded-t-2xl sm:rounded-2xl max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden">
            <div className="px-5 py-4 bg-white border-b border-slate-200 flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-900">
                Campus Profile &amp; Backup
              </span>
              <button
                type="button"
                onClick={() => setShowVaultModal(false)}
                className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-500 hover:text-slate-900 rounded-lg"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto">
              <Suspense fallback={<ScreenLoading />}>
              <OwnershipView
                decks={decks}
                cards={cards}
                quizzes={quizzes}
                user={user}
                profile={profile}
                onProfileUpdated={(updated) =>
                  setProfile((prev) =>
                    prev
                      ? {
                          ...prev,
                          displayName: updated.displayName,
                          university: updated.university,
                          department: updated.department,
                          preferredCurrency: updated.preferredCurrency,
                        }
                      : prev
                  )
                }
                onRequestSignIn={() => void handleSignIn()}
              />
              </Suspense>
            </div>
          </div>
        </div>
      )}

      {showSettingsModal && (
        <Suspense fallback={null}>
        <SettingsModal
          onClose={() => setShowSettingsModal(false)}
          onKeyUpdated={() => setHasApiKey(Boolean(getActiveGeminiApiKey()))}
        />
        </Suspense>
      )}
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StudyPalShell />
    </ErrorBoundary>
  );
}
