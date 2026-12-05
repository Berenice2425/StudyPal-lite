import React, { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { CheckCircle2, Download, HardDrive, Shield } from 'lucide-react';
import type { LocalCard, LocalDeck, LocalQuizQuestion } from '../lib/db.ts';
import { exportAllDataAsJson } from '../lib/exportUtils.ts';
import {
  updateUserProfile,
  type CloudUserProfile,
  type PreferredCurrency,
} from '../lib/firebase.ts';
import { toFriendlyError } from '../lib/friendlyErrors.ts';

interface OwnershipViewProps {
  decks: LocalDeck[];
  cards: LocalCard[];
  quizzes: LocalQuizQuestion[];
  user: User | null;
  profile: CloudUserProfile | null;
  onProfileUpdated: (updated: {
    displayName: string;
    university: string;
    department: string;
    preferredCurrency: PreferredCurrency;
  }) => void;
  onRequestSignIn: () => void;
}

export function OwnershipView({
  decks,
  cards,
  quizzes,
  user,
  profile,
  onProfileUpdated,
  onRequestSignIn,
}: OwnershipViewProps) {
  const [displayName, setDisplayName] = useState(
    profile?.displayName || user?.displayName || 'Student'
  );
  const [university, setUniversity] = useState(profile?.university || 'Open Campus');
  const [department, setDepartment] = useState(profile?.department || 'General Studies');
  const [preferredCurrency, setPreferredCurrency] = useState<PreferredCurrency>(
    profile?.preferredCurrency || 'USD'
  );
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName || user?.displayName || 'Student');
      setUniversity(profile.university || 'Open Campus');
      setDepartment(profile.department || 'General Studies');
      setPreferredCurrency(profile.preferredCurrency || 'USD');
    } else if (user) {
      setDisplayName(user.displayName || 'Student');
    }
  }, [profile, user]);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) {
      onRequestSignIn();
      return;
    }
    setSaving(true);
    setSavedMsg(null);
    setSaveError(null);
    try {
      await updateUserProfile(user.uid, {
        displayName,
        university,
        department,
        preferredCurrency,
      });
      onProfileUpdated({
        displayName: displayName.trim() || 'Student',
        university: university.trim() || 'Open Campus',
        department: department.trim() || 'General Studies',
        preferredCurrency,
      });
      setSavedMsg('Campus profile saved.');
    } catch (err) {
      setSaveError(toFriendlyError(err, 'Unable to save your campus profile right now.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto space-y-8">
      <div className="space-y-2 pb-6 border-b border-slate-200">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
          Campus Profile &amp; Backup
        </h1>
        <p className="text-[15px] text-slate-600 max-w-2xl">
          Your notes and flashcards are always yours—saved privately on this device with zero lock-in, and backed up automatically when you sign in.
        </p>
      </div>

      {/* Local-First Storage & Campus Account */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <HardDrive className="w-4 h-4 text-sky-600" />
              Saved on This Device
            </h2>
            <p className="text-xs text-slate-500">
              Stored safely offline right in your browser for both Guest and Google accounts.
            </p>
          </div>

          <div className="grid grid-cols-3 gap-4 py-3 border-y border-slate-100">
            <div>
              <p className="text-xs text-slate-500">Decks</p>
              <p className="text-lg font-bold font-mono-tabular text-slate-900">{decks.length}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Flashcards</p>
              <p className="text-lg font-bold font-mono-tabular text-slate-900">{cards.length}</p>
            </div>
            <div>
              <p className="text-xs text-slate-500">Quiz Items</p>
              <p className="text-lg font-bold font-mono-tabular text-slate-900">{quizzes.length}</p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => exportAllDataAsJson(decks, cards, quizzes)}
            className="inline-flex items-center gap-2 px-4 min-h-[40px] text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
          >
            <Download className="w-3.5 h-3.5" />
            Download StudyPal Backup File
          </button>
        </section>

        <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <Shield className="w-4 h-4 text-emerald-700" />
              Campus Identity &amp; Reward Preferences
            </h2>
            <p className="text-xs text-slate-500">
              Sign in with Google to set your school, department, and preferred reward currency.
            </p>
          </div>

          {!user ? (
            <div className="pt-2 space-y-3">
              <p className="text-xs text-slate-600 leading-relaxed">
                You are currently studying as a Guest. All {decks.length} local decks remain on this device when you connect Google Sign-In.
              </p>
              <button
                type="button"
                onClick={onRequestSignIn}
                className="px-4 min-h-[40px] text-xs font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700"
              >
                Upgrade with Google Sign-In
              </button>
            </div>
          ) : (
            <form onSubmit={(e) => void handleSaveProfile(e)} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Display Name
                </label>
                <input
                  type="text"
                  required
                  maxLength={80}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    University Name
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={120}
                    value={university}
                    onChange={(e) => setUniversity(e.target.value)}
                    placeholder="e.g. University of Lagos"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Department
                  </label>
                  <input
                    type="text"
                    required
                    maxLength={100}
                    value={department}
                    onChange={(e) => setDepartment(e.target.value)}
                    placeholder="e.g. Computer Science"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Preferred Reward Currency
                </label>
                <select
                  value={preferredCurrency}
                  onChange={(e) => setPreferredCurrency(e.target.value as PreferredCurrency)}
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                >
                  <option value="USD">USD ($) — US Dollar</option>
                  <option value="NGN">NGN (₦) — Nigerian Naira</option>
                  <option value="EUR">EUR (€) — Euro</option>
                  <option value="GBP">GBP (£) — British Pound</option>
                </select>
              </div>
              <div className="flex items-center justify-between pt-1">
                <span className="text-xs font-mono-tabular text-slate-500">
                  Plan: {profile?.proTier ? 'StudyPal Pro' : 'Free Plan ($0)'}
                </span>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 min-h-[40px] text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50"
                >
                  {saving ? 'Saving...' : 'Save Campus Profile'}
                </button>
              </div>
              {savedMsg && (
                <p className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  {savedMsg}
                </p>
              )}
              {saveError && (
                <p className="text-xs font-medium text-red-700 break-words">{saveError}</p>
              )}
            </form>
          )}
        </section>
      </div>

      {/* Student Plans & Features */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="p-6 border-b border-slate-200 flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              StudyPal Plans &amp; Features
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Built for secondary school and university students—all core study tools are completely free.
            </p>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-semibold text-slate-500 bg-slate-50">
                <th className="py-3 px-6">Plan</th>
                <th className="py-3 px-6">Price</th>
                <th className="py-3 px-6">What&apos;s Included</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm text-slate-700">
              <tr>
                <td className="py-3.5 px-6 font-semibold text-slate-900">Free Student Plan</td>
                <td className="py-3.5 px-6 font-mono-tabular">$0 Forever</td>
                <td className="py-3.5 px-6">
                  Offline device storage, smart daily review, Cram Mode, study note &amp; Anki downloads, and shared Course Hub decks.
                </td>
              </tr>
              <tr>
                <td className="py-3.5 px-6 font-semibold text-slate-900">StudyPal Pro</td>
                <td className="py-3.5 px-6 font-mono-tabular">$3.99 – $4.99 / mo</td>
                <td className="py-3.5 px-6">
                  Automatic cloud sync across devices, 500 smart study kits/month, audio lecture notes, and offline access.
                </td>
              </tr>
              <tr>
                <td className="py-3.5 px-6 font-semibold text-slate-900">Study Q&amp;A &amp; Stars</td>
                <td className="py-3.5 px-6 font-mono-tabular">100 ⭐ Starter</td>
                <td className="py-3.5 px-6">
                  Reward clear classmate explanations with Study Stars ⭐—top Star earners qualify for airtime &amp; gift card perks in v1.1!
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
