import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  FileText,
  Info,
  Loader2,
  Mic,
  ShieldAlert,
  Square,
  Upload,
} from 'lucide-react';
import { createEmptyCard } from 'ts-fsrs';
import { localDb } from '../lib/db.ts';
import {
  chunkExtractedPages,
  chunkPlainText,
  extractPdfPages,
  type SemanticChunk,
} from '../lib/pdfExtractor.ts';
import { checkExamIntegrity, type GeneratedStudyKitDTO } from '../shared/schemas.ts';
import {
  blobToBase64,
  generateStudyKitClient,
  generateStudyKitWithAudioClient,
  transcribeAudioClient,
  getActiveGeminiApiKey,
} from '../lib/geminiBrowser.ts';
import { generateFallbackStudyKit } from '../lib/fallbackStudyEngine.ts';

interface IngestViewProps {
  defaultUniversity: string;
  offlineMode?: boolean;
  hasApiKey?: boolean;
  onOpenSettings?: () => void;
  onDeckCreated: (deckId: string) => Promise<void>;
}

type SourceTab = 'pdf' | 'text' | 'audio';

interface AudioFileRecord {
  blob: Blob;
  mimeType: string;
  name: string;
  durationSeconds?: number;
}

function formatRecordingTime(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export function IngestView({
  defaultUniversity,
  offlineMode = false,
  hasApiKey,
  onOpenSettings,
  onDeckCreated,
}: IngestViewProps) {
  const [sourceTab, setSourceTab] = useState<SourceTab>('pdf');
  const [courseCode, setCourseCode] = useState('');
  const [titleHint, setTitleHint] = useState('');
  const [semester, setSemester] = useState('Fall 2026');
  const [examDate, setExamDate] = useState('');
  const [inferenceMode, setInferenceMode] = useState<'standard' | 'stem_reasoning'>('standard');

  // PDF extraction state
  const [pdfName, setPdfName] = useState<string | null>(null);
  const [pdfProgress, setPdfProgress] = useState<{ current: number; total: number } | null>(null);
  const [extractedChunks, setExtractedChunks] = useState<SemanticChunk[]>([]);

  // Text & Voice transcript state
  const [rawText, setRawText] = useState('');
  const [voiceTranscript, setVoiceTranscript] = useState('');

  // Audio recording, live speech transcription & file upload state
  const [isRecording, setIsRecording] = useState(false);
  const [isSpeechLive, setIsSpeechLive] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [audioFileState, setAudioFileState] = useState<AudioFileRecord | null>(null);
  const [transcribing, setTranscribing] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const speechRecognitionRef = useRef<any>(null);
  const isRecordingRef = useRef(false);
  const audioChunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const recordingSecondsRef = useRef<number>(0);
  const voiceTranscriptRef = useRef<string>('');
  const baseTranscriptRef = useRef<string>('');
  const finalTranscriptRef = useRef<string>('');
  const sessionFinalRef = useRef<string>('');
  const liveSpeechHadResultRef = useRef<boolean>(false);
  const skipAutoTranscribeOnStopRef = useRef<boolean>(false);

  useEffect(() => {
    voiceTranscriptRef.current = voiceTranscript;
  }, [voiceTranscript]);

  useEffect(() => {
    return () => {
      isRecordingRef.current = false;
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      if (speechRecognitionRef.current) {
        try {
          speechRecognitionRef.current.stop();
        } catch {
          // ignore
        }
        speechRecognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // ignore
        }
      }
    };
  }, []);

  // Generation & Integrity state
  const [generating, setGenerating] = useState(false);
  const [integrityWarning, setIntegrityWarning] = useState<string | null>(null);
  const [guidanceNote, setGuidanceNote] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const handlePdfFile = async (file: File) => {
    setGuidanceNote(null);
    setIntegrityWarning(null);
    setStatusNote(null);
    setPdfName(file.name);
    if (!titleHint) {
      setTitleHint(file.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' '));
    }
    try {
      const pages = await extractPdfPages(file, (current, total) => {
        setPdfProgress({ current, total });
      });
      if (pages.length === 0) {
        setGuidanceNote('No extractable text found in this PDF. Try pasting lecture notes instead.');
        setExtractedChunks([]);
        return;
      }
      const fullPreview = pages.map((p) => p.text).join('\n');
      const integrity = checkExamIntegrity(fullPreview);
      if (!integrity.allowed) {
        setIntegrityWarning(integrity.reason || 'Blocked by Academic Integrity Filter.');
        setExtractedChunks([]);
        return;
      }
      const chunks = chunkExtractedPages(pages);
      setExtractedChunks(chunks);
      setStatusNote(
        `Extracted ${pages.length} pages locally in your browser into ${chunks.length} context-preserving chunks.`
      );
    } catch (err) {
      setGuidanceNote(err instanceof Error ? err.message : 'Failed to parse PDF locally.');
    } finally {
      setPdfProgress(null);
    }
  };

  const processAudioBlob = async (blob: Blob, name = 'Lecture Recording', durationSeconds?: number) => {
    const mimeType = blob.type || 'audio/webm';
    setAudioFileState({
      blob,
      mimeType,
      name,
      durationSeconds,
    });
    setGuidanceNote(null);
    setIntegrityWarning(null);

    if (!getActiveGeminiApiKey() || offlineMode) {
      setStatusNote(`Audio ready • ${name}. Click "Generate Grounded Study Kit" below to build your deck!`);
      return;
    }

    setStatusNote(`Audio ready • ${name}. Transcribing lecture audio...`);
    setTranscribing(true);
    try {
      const base64Audio = await blobToBase64(blob);
      const data = await transcribeAudioClient(base64Audio, mimeType);
      if (data.transcript && data.transcript.trim()) {
        setVoiceTranscript(data.transcript.trim());
        setStatusNote(`Audio transcribed successfully! Review the transcript or click "Generate Grounded Study Kit".`);
      } else {
        setStatusNote(`Audio ready • ${name}. Ready to generate your study kit!`);
      }
    } catch {
      // Suppress intermediate transcription errors and keep audio ready for direct generation
      setStatusNote(`Audio ready • ${name}. Click "Generate Grounded Study Kit" below to build your deck!`);
    } finally {
      setTranscribing(false);
    }
  };

  const stopActiveRecording = (skipBackupTranscription = false) => {
    skipAutoTranscribeOnStopRef.current = skipBackupTranscription;
    isRecordingRef.current = false;
    setIsRecording(false);
    setIsSpeechLive(false);

    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    if (speechRecognitionRef.current) {
      try {
        speechRecognitionRef.current.stop();
      } catch {
        // ignore
      }
      speechRecognitionRef.current = null;
    }

    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      try {
        mediaRecorderRef.current.stop();
      } catch (err) {
        console.warn('Error stopping media recorder:', err);
      }
    }
  };

  const toggleRecording = async () => {
    setGuidanceNote(null);
    setIntegrityWarning(null);

    if (isRecordingRef.current || isRecording) {
      stopActiveRecording(false);
      return;
    }

    // Check if microphone is accessible in the current browser/iframe context
    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== 'function'
    ) {
      setGuidanceNote(
        'Microphone blocked in preview — open the app in a new tab or click "Upload Audio" to select a voice recording.'
      );
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      let mimeType = 'audio/webm';
      if (typeof MediaRecorder.isTypeSupported === 'function') {
        if (MediaRecorder.isTypeSupported('audio/webm;codecs=opus')) {
          mimeType = 'audio/webm;codecs=opus';
        } else if (MediaRecorder.isTypeSupported('audio/webm')) {
          mimeType = 'audio/webm';
        } else if (MediaRecorder.isTypeSupported('audio/mp4')) {
          mimeType = 'audio/mp4';
        } else if (MediaRecorder.isTypeSupported('audio/ogg')) {
          mimeType = 'audio/ogg';
        }
      }

      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
      audioChunksRef.current = [];
      skipAutoTranscribeOnStopRef.current = false;
      liveSpeechHadResultRef.current = false;
      baseTranscriptRef.current = voiceTranscriptRef.current.trim()
        ? `${voiceTranscriptRef.current.trim()}\n`
        : '';
      finalTranscriptRef.current = '';
      sessionFinalRef.current = '';

      setRecordingSeconds(0);
      recordingSecondsRef.current = 0;

      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
      timerRef.current = window.setInterval(() => {
        setRecordingSeconds((prev) => {
          const next = prev + 1;
          recordingSecondsRef.current = next;
          return next;
        });
      }, 1000);

      isRecordingRef.current = true;
      setIsRecording(true);

      // Start native Web Speech API in parallel for real-time live transcription
      const SpeechRecognitionCtor =
        typeof window !== 'undefined'
          ? (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
          : null;

      if (SpeechRecognitionCtor) {
        try {
          const recognition = new SpeechRecognitionCtor();
          recognition.continuous = true;
          recognition.interimResults = true;
          recognition.lang = 'en-US';

          recognition.onresult = (event: any) => {
            let sessionFinal = '';
            let sessionInterim = '';
            for (let i = 0; i < event.results.length; i++) {
              const piece = event.results[i]?.[0]?.transcript || '';
              if (event.results[i].isFinal) {
                sessionFinal += piece;
              } else {
                sessionInterim += piece;
              }
            }
            sessionFinalRef.current = sessionFinal;
            const combined = `${baseTranscriptRef.current}${finalTranscriptRef.current}${sessionFinal}${sessionInterim}`.trim();
            if (combined) {
              liveSpeechHadResultRef.current = true;
              setVoiceTranscript(combined);
            }
          };

          recognition.onerror = (event: any) => {
            // Keep MediaRecorder running as backup if browser speech recognition errors or is unavailable
            if (event?.error === 'not-allowed' || event?.error === 'service-not-allowed') {
              setIsSpeechLive(false);
            }
          };

          recognition.onend = () => {
            if (sessionFinalRef.current) {
              finalTranscriptRef.current += `${sessionFinalRef.current} `;
              sessionFinalRef.current = '';
            }
            if (isRecordingRef.current) {
              try {
                recognition.start();
              } catch {
                // Ignore restart errors if stopping
              }
            }
          };

          recognition.start();
          speechRecognitionRef.current = recognition;
          setIsSpeechLive(true);
        } catch {
          setIsSpeechLive(false);
        }
      } else {
        setIsSpeechLive(false);
      }

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          audioChunksRef.current.push(e.data);
        }
      };

      recorder.onstop = () => {
        try {
          stream.getTracks().forEach((track) => track.stop());
        } catch (e) {
          console.warn('Error stopping stream tracks:', e);
        }
        const finalDuration = recordingSecondsRef.current || 1;
        const actualMime = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(audioChunksRef.current, { type: actualMime });
        const name = `Voice Recording (${formatRecordingTime(finalDuration)})`;

        if (skipAutoTranscribeOnStopRef.current) {
          skipAutoTranscribeOnStopRef.current = false;
          setAudioFileState({
            blob,
            mimeType: actualMime,
            name,
            durationSeconds: finalDuration,
          });
          return;
        }

        // If Web Speech API already transcribed words live, keep them and avoid overwriting with Gemini
        if (liveSpeechHadResultRef.current && voiceTranscriptRef.current.trim()) {
          setAudioFileState({
            blob,
            mimeType: actualMime,
            name,
            durationSeconds: finalDuration,
          });
          setStatusNote(
            'Live transcript captured! Review or edit below, or click "Generate Grounded Study Kit".'
          );
          return;
        }

        // Backup: Web Speech API wasn't supported or produced no words -> transcribe audio blob via Gemini
        void processAudioBlob(blob, name, finalDuration);
      };

      recorder.start(250);
      mediaRecorderRef.current = recorder;
    } catch (err) {
      isRecordingRef.current = false;
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      setIsRecording(false);
      setIsSpeechLive(false);
      console.warn('Microphone permission check:', err);
      setGuidanceNote(
        'Microphone blocked in preview — open the app in a new tab or click "Upload Audio" to select a voice recording.'
      );
    }
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setGuidanceNote(null);
    setIntegrityWarning(null);
    setStatusNote(null);

    if (isRecordingRef.current || isRecording) {
      stopActiveRecording(true);
    }

    const hasAudioFile = sourceTab === 'audio' && Boolean(audioFileState?.blob);
    const hasVoiceTranscript = sourceTab === 'audio' && Boolean(voiceTranscript.trim());

    if (sourceTab === 'audio') {
      if (!hasAudioFile && !hasVoiceTranscript) {
        setGuidanceNote('Please record/upload lecture audio or paste a voice transcript.');
        return;
      }
    } else if (sourceTab === 'pdf') {
      if (extractedChunks.length === 0) {
        setGuidanceNote('Please drop or choose a lecture PDF first.');
        return;
      }
    } else if (sourceTab === 'text') {
      if (!rawText.trim()) {
        setGuidanceNote('Please paste your lecture notes or slide text.');
        return;
      }
    }

    const textChunks: SemanticChunk[] =
      sourceTab === 'pdf'
        ? extractedChunks
        : sourceTab === 'text'
        ? chunkPlainText(rawText)
        : hasVoiceTranscript
        ? chunkPlainText(voiceTranscript)
        : [
            {
              pageNumber: 1,
              text: `Lecture Audio Recording: ${audioFileState?.name || 'Voice Recording'} (${formatRecordingTime(
                audioFileState?.durationSeconds || 0
              )}). Review key lecture concepts and expand your transcript notes in the Study Guide editor.`,
            },
          ];

    const combined = textChunks.map((c) => c.text).join('\n');
    const localIntegrity = checkExamIntegrity(combined);
    if (!localIntegrity.allowed) {
      setIntegrityWarning(localIntegrity.reason || 'Blocked by Academic Integrity Filter.');
      return;
    }

    setGenerating(true);

    let apiFallbackReason: string | undefined;

    try {
      let studyKit: GeneratedStudyKitDTO | null = null;
      let usedFallback = false;

      const activeKey = !offlineMode ? getActiveGeminiApiKey() : '';

      if (offlineMode) {
        apiFallbackReason = 'Offline mode enabled';
      } else if (!activeKey) {
        apiFallbackReason = 'No Gemini API key saved';
      } else {
        try {
          if (sourceTab === 'audio' && hasAudioFile && audioFileState && !hasVoiceTranscript) {
            const base64Audio = await blobToBase64(audioFileState.blob);
            studyKit = await generateStudyKitWithAudioClient(
              base64Audio,
              audioFileState.mimeType,
              titleHint.trim() || undefined,
              courseCode.trim() ? courseCode.trim().toUpperCase() : undefined,
              inferenceMode
            );
          } else {
            studyKit = await generateStudyKitClient(
              textChunks.slice(0, 12),
              titleHint.trim() || undefined,
              courseCode.trim() ? courseCode.trim().toUpperCase() : undefined,
              inferenceMode
            );
          }
        } catch (apiErr) {
          apiFallbackReason = apiErr instanceof Error ? apiErr.message : String(apiErr);
          console.warn('AI Cloud unavailable, using Local Smart Extractor:', apiFallbackReason);
          studyKit = null;
        }
      }

      if (!studyKit) {
        usedFallback = true;
        studyKit = generateFallbackStudyKit(
          textChunks,
          titleHint.trim() || undefined,
          courseCode.trim() ? courseCode.trim().toUpperCase() : undefined,
          inferenceMode
        );
      }

      const now = new Date();
      const deckId = `deck-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const finalCourseCode = (
        courseCode.trim() ||
        studyKit?.suggested_course_code ||
        'GEN-101'
      ).toUpperCase();

      await localDb.decks.add({
        id: deckId,
        title: studyKit.title || `${finalCourseCode} Study Kit`,
        courseCode: finalCourseCode,
        university: defaultUniversity || 'Open Campus',
        semester: semester.trim() || 'Fall 2026',
        markdownNotes: studyKit.markdown_guide || '',
        examDate: examDate ? new Date(`${examDate}T09:00:00`).toISOString() : undefined,
        sourceType: sourceTab === 'pdf' ? 'pdf' : sourceTab === 'audio' ? 'audio' : 'notes',
        cachedHit: false,
        generatedOfflineFallback: usedFallback,
        aiFallbackReason: usedFallback ? apiFallbackReason : undefined,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });

      if (Array.isArray(studyKit.flashcards)) {
        await localDb.cards.bulkAdd(
          studyKit.flashcards.map((c, idx) => ({
            id: `${deckId}-${c.id || idx}`,
            deckId,
            front: c.front,
            back: c.back,
            sourcePage: c.source_page,
            sourceReference: c.source_reference,
            difficultyTag: c.difficulty_tag || 'foundational',
            fsrsCard: createEmptyCard(now),
            createdAt: now.toISOString(),
          }))
        );
      }

      if (Array.isArray(studyKit.quiz)) {
        await localDb.quizzes.bulkAdd(
          studyKit.quiz.map((q, idx) => ({
            id: `${deckId}-q${idx}`,
            deckId,
            question: q.question,
            options: q.options || [],
            correctIndex: typeof q.correct_index === 'number' ? q.correct_index : 0,
            explanation: q.explanation || '',
            sourcePage: q.source_page,
            sourceReference: q.source_reference,
            attemptCount: 0,
          }))
        );
      }

      await onDeckCreated(deckId);
    } catch (outerErr) {
      const safeguardReason =
        apiFallbackReason ||
        (outerErr instanceof Error ? outerErr.message : String(outerErr));
      // Ultimate safeguard: fallback engine ensures generation never fails
      const now = new Date();
      const deckId = `deck-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const fallbackKit = generateFallbackStudyKit(
        textChunks,
        titleHint.trim() || undefined,
        courseCode.trim() ? courseCode.trim().toUpperCase() : undefined,
        inferenceMode
      );
      const finalCourseCode = (courseCode.trim() || fallbackKit.suggested_course_code || 'GEN-101').toUpperCase();

      await localDb.decks.add({
        id: deckId,
        title: fallbackKit.title,
        courseCode: finalCourseCode,
        university: defaultUniversity || 'Open Campus',
        semester: semester.trim() || 'Fall 2026',
        markdownNotes: fallbackKit.markdown_guide,
        examDate: examDate ? new Date(`${examDate}T09:00:00`).toISOString() : undefined,
        sourceType: sourceTab === 'pdf' ? 'pdf' : sourceTab === 'audio' ? 'audio' : 'notes',
        cachedHit: false,
        generatedOfflineFallback: true,
        aiFallbackReason: safeguardReason,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      });

      await localDb.cards.bulkAdd(
        fallbackKit.flashcards.map((c, idx) => ({
          id: `${deckId}-${c.id || idx}`,
          deckId,
          front: c.front,
          back: c.back,
          sourcePage: c.source_page,
          sourceReference: c.source_reference,
          difficultyTag: c.difficulty_tag,
          fsrsCard: createEmptyCard(now),
          createdAt: now.toISOString(),
        }))
      );

      await localDb.quizzes.bulkAdd(
        fallbackKit.quiz.map((q, idx) => ({
          id: `${deckId}-q${idx}`,
          deckId,
          question: q.question,
          options: q.options,
          correctIndex: q.correct_index,
          explanation: q.explanation,
          sourcePage: q.source_page,
          sourceReference: q.source_reference,
          attemptCount: 0,
        }))
      );

      await onDeckCreated(deckId);
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="space-y-2">
        <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900 text-balance">
          Study Kit Generator
        </h1>
        <p className="text-[15px] text-slate-600">
          Drop a lecture PDF, paste class notes, or record a voice transcript. Every study guide (with LaTeX math), 15–25 flashcards, and 10 quiz questions are strictly grounded in your material and saved offline automatically.
        </p>
      </div>

      <form onSubmit={(e) => void handleGenerate(e)} className="space-y-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-6">
          {/* Input Source & Reasoning Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'pdf', label: 'PDF Upload', icon: Upload },
                  { id: 'text', label: 'Lecture Text', icon: FileText },
                  { id: 'audio', label: 'Voice / Transcript', icon: Mic },
                ] as const
              ).map(({ id, label, icon: Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setSourceTab(id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 min-h-[40px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    sourceTab === id
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {label}
                </button>
              ))}
            </div>

            {!offlineMode && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setInferenceMode('standard')}
                  className={`px-3 min-h-[36px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    inferenceMode === 'standard'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Balanced Study Kit
                </button>
                <button
                  type="button"
                  onClick={() => setInferenceMode('stem_reasoning')}
                  className={`px-3 min-h-[36px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                    inferenceMode === 'stem_reasoning'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Math & Science Formulas
                </button>
              </div>
            )}
          </div>

          {/* Input Option 1: PDF Drag-and-Drop */}
          {sourceTab === 'pdf' && (
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const file = e.dataTransfer.files?.[0];
                if (file && file.type === 'application/pdf') {
                  void handlePdfFile(file);
                }
              }}
              className="border border-dashed border-slate-300 rounded-xl p-8 text-center space-y-3 bg-slate-50/70"
            >
              <Upload className="w-6 h-6 text-slate-500 mx-auto" />
              <div className="space-y-1">
                <p className="text-sm font-medium text-slate-900">
                  {pdfName ? pdfName : 'Drag & drop a lecture PDF here, or choose a file'}
                </p>
                <p className="text-xs text-slate-500">
                  Your PDF is processed privately right on your device.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-4 min-h-[42px] text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer">
                Choose PDF File
                <input
                  type="file"
                  accept="application/pdf"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handlePdfFile(file);
                  }}
                />
              </label>
              {pdfProgress && (
                <p className="text-xs font-mono-tabular text-sky-700">
                  Extracting page {pdfProgress.current} of {pdfProgress.total}...
                </p>
              )}
            </div>
          )}

          {/* Input Option 2: Paste Lecture Text */}
          {sourceTab === 'text' && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Lecture Notes, Textbook Excerpt, or Slide Text
              </label>
              <textarea
                rows={9}
                value={rawText}
                onChange={(e) => setRawText(e.target.value)}
                placeholder="Paste your lecture slides, class notes, or formulas here..."
                className="w-full p-3.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
            </div>
          )}

          {/* Input Option 3: Record / Upload Audio OR Paste Voice Transcript */}
          {sourceTab === 'audio' && (
            <div className="space-y-4">
              <div className="border border-slate-200 rounded-xl p-5 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold text-slate-900">Record or Upload Lecture Audio</p>
                    {isRecording && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 text-xs font-semibold text-red-700 bg-red-100 rounded-full animate-pulse">
                        <span className="w-2 h-2 rounded-full bg-red-600" />
                        {isSpeechLive
                          ? `Listening & transcribing live... (${formatRecordingTime(recordingSeconds)})`
                          : `Recording... (${formatRecordingTime(recordingSeconds)})`}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-500">
                    Words appear live in the transcript box below as you speak, or upload an existing audio recording.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={transcribing}
                    onClick={() => void toggleRecording()}
                    className={`inline-flex items-center gap-2 px-4 min-h-[42px] text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                      isRecording
                        ? 'bg-red-600 text-white hover:bg-red-700 shadow-sm'
                        : 'bg-slate-900 text-white hover:bg-slate-800'
                    }`}
                  >
                    {isRecording ? (
                      <>
                        <Square className="w-3.5 h-3.5 fill-current" />
                        <span>Stop Recording ({formatRecordingTime(recordingSeconds)})</span>
                      </>
                    ) : (
                      <>
                        <Mic className="w-3.5 h-3.5" />
                        <span>Record Mic</span>
                      </>
                    )}
                  </button>

                  <label className="inline-flex items-center gap-2 px-4 min-h-[42px] text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer">
                    <Upload className="w-3.5 h-3.5 text-slate-500" />
                    Upload Audio
                    <input
                      type="file"
                      accept="audio/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          void processAudioBlob(file, file.name);
                          e.target.value = '';
                        }
                      }}
                    />
                  </label>
                </div>
              </div>

              {audioFileState && (
                <div className="flex items-center justify-between text-xs text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    <span className="font-medium">
                      Audio ready • {audioFileState.name}
                      {audioFileState.durationSeconds ? ` (${formatRecordingTime(audioFileState.durationSeconds)})` : ''}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setAudioFileState(null);
                      setStatusNote(null);
                    }}
                    className="text-xs text-slate-500 hover:text-slate-800 underline ml-2 cursor-pointer"
                  >
                    Remove audio
                  </button>
                </div>
              )}

              {transcribing && (
                <p className="inline-flex items-center gap-2 text-xs text-sky-700 font-medium">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Transcribing lecture audio with Gemini...
                </p>
              )}

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Voice Lecture Transcript
                </label>
                <textarea
                  rows={7}
                  value={voiceTranscript}
                  onChange={(e) => setVoiceTranscript(e.target.value)}
                  placeholder="Recorded audio transcript appears here, or paste a voice lecture transcript directly..."
                  className="w-full p-3.5 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                />
              </div>
            </div>
          )}

          {/* Optional Metadata */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Course Code (optional)
              </label>
              <input
                type="text"
                maxLength={24}
                value={courseCode}
                onChange={(e) => setCourseCode(e.target.value)}
                placeholder="Auto-suggested (e.g. BIO-101)"
                className="w-full px-3 py-2 text-sm font-mono-tabular border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Title Hint (optional)
              </label>
              <input
                type="text"
                maxLength={140}
                value={titleHint}
                onChange={(e) => setTitleHint(e.target.value)}
                placeholder="Auto-generated from notes"
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Semester
              </label>
              <input
                type="text"
                maxLength={40}
                value={semester}
                onChange={(e) => setSemester(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Upcoming Test Date
              </label>
              <input
                type="date"
                value={examDate}
                onChange={(e) => setExamDate(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono-tabular border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              />
            </div>
          </div>

          {statusNote && (
            <div className="flex items-start gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-3.5">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{statusNote}</span>
            </div>
          )}

          {integrityWarning && (
            <div
              role="alert"
              className="flex items-start gap-3 text-sm text-amber-950 bg-amber-50 border border-amber-300 rounded-xl p-4"
            >
              <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">Academic Integrity Filter Triggered</p>
                <p className="text-xs leading-relaxed text-amber-900">{integrityWarning}</p>
              </div>
            </div>
          )}

          {guidanceNote && (
            <div className="flex items-start gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3.5">
              <Info className="w-4 h-4 shrink-0 mt-0.5 text-amber-600" />
              <span>{guidanceNote}</span>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-2">
            <span className="text-xs text-slate-500">
              {offlineMode
                ? 'Offline Mode: saves Markdown & section cards directly to IndexedDB'
                : 'Gemini Flash · Academic Integrity Filter · 15–25 Cards & 10-Q Quiz'}
            </span>
            <button
              type="submit"
              disabled={generating || transcribing || (isRecording && !voiceTranscript.trim())}
              className="inline-flex items-center justify-center gap-2 px-5 min-h-[44px] text-sm font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              {generating && <Loader2 className="w-4 h-4 animate-spin" />}
              {generating
                ? 'Evaluating Integrity & Generating...'
                : offlineMode
                ? 'Save Offline Study Deck'
                : 'Generate Grounded Study Kit'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
