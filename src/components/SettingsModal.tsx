import React, { useState } from 'react';
import { KeyRound, ShieldCheck, X } from 'lucide-react';

interface SettingsModalProps {
  onClose: () => void;
  onKeyUpdated?: () => void;
}

export function SettingsModal({ onClose, onKeyUpdated }: SettingsModalProps) {
  const [apiKey, setApiKey] = useState(() => {
    try {
      const raw =
        localStorage.getItem('studypal_gemini_api_key') ||
        localStorage.getItem('studypal_custom_ai_key') ||
        '';
      return raw.trim();
    } catch {
      return '';
    }
  });
  const [saved, setSaved] = useState(false);

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const cleanKey = apiKey.trim();
      if (cleanKey) {
        localStorage.setItem('studypal_gemini_api_key', cleanKey);
      } else {
        localStorage.removeItem('studypal_gemini_api_key');
      }
      localStorage.removeItem('studypal_custom_ai_key');
      setSaved(true);
      onKeyUpdated?.();
      window.dispatchEvent(new Event('studypal_api_key_updated'));
      setTimeout(() => {
        setSaved(false);
        onClose();
      }, 900);
    } catch {
      // Ignore storage errors
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-2xl max-w-md w-full p-6 space-y-5 shadow-xl">
        <div className="flex items-center justify-between border-b border-slate-100 pb-4">
          <div className="flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-sky-600" />
            <h2 className="text-base font-semibold text-slate-900">App Preferences &amp; AI Key</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-900 rounded-lg"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="space-y-4">
          <div className="p-4 bg-sky-50 border border-sky-200 rounded-xl space-y-2.5 text-xs text-slate-800">
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="font-semibold text-sky-700 hover:text-sky-800 underline inline-flex items-center gap-1"
            >
              Get a free AI key in 30 seconds from Google AI Studio →
            </a>
            <ol className="list-decimal list-inside space-y-1 text-slate-700 leading-relaxed">
              <li>Sign in with your Google account and click &quot;Create key&quot;.</li>
              <li>Copy your key (starts with AQ. or AIza...) and paste it below.</li>
              <li>Click Save — it stays saved in your browser so you only do this once!</li>
            </ol>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-800 mb-1">
              Optional Free AI Key
            </label>
            <p className="text-xs text-slate-500 mb-2 leading-relaxed">
              StudyPal works right away using Built-in Study Mode. Add a free Google AI key here anytime for deeper summaries, handwriting reading, and audio notes.
            </p>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="AQ... or AIza..."
              className="w-full px-3.5 py-2.5 text-sm font-mono-tabular border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
            />
          </div>

          <div className="flex items-center justify-between pt-2">
            <span className="inline-flex items-center gap-1.5 text-[11px] text-emerald-700 font-medium">
              <ShieldCheck className="w-3.5 h-3.5" />
              Stored securely on this device only
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800"
              >
                {saved ? 'Saved!' : 'Save Key'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
