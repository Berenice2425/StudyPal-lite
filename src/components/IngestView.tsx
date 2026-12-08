import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Camera,
  CheckCircle2,
  FileText,
  Info,
  Loader2,
  Mic,
  ShieldAlert,
  Sigma,
  Square,
  Upload,
  X,
} from 'lucide-react';
import { createEmptyCard } from 'ts-fsrs';
import { localDb } from '../lib/db.ts';
import { PUBLISH_LEVEL_OPTIONS, SEMESTER_OPTIONS } from '../lib/campusCatalog.ts';
import {
  chunkExtractedPages,
  chunkPlainText,
  extractPdfPages,
  type SemanticChunk,
} from '../lib/pdfExtractor.ts';
import { checkExamIntegrity, type GeneratedStudyKitDTO, type StudyMode } from '../shared/schemas.ts';
import {
  blobToBase64,
  generateStudyKitClient,
  generateStudyKitWithAudioClient,
  generateStudyKitWithImageClient,
  transcribeAudioClient,
  getActiveGeminiApiKey,
} from '../lib/geminiBrowser.ts';
import { generateFallbackStudyKit } from '../lib/fallbackStudyEngine.ts';
import { toFriendlyError } from '../lib/friendlyErrors.ts';

interface IngestViewProps {
  defaultUniversity: string;
  offlineMode?: boolean;
  hasApiKey?: boolean;
  onOpenSettings?: () => void;
  onDeckCreated: (deckId: string) => Promise<void>;
}

type SourceTab = 'upload' | 'text' | 'audio';
type UploadedFileKind = 'pdf' | 'docx' | 'image';

interface ImageFileRecord {
  file: File;
  mimeType: string;
  name: string;
  previewUrl: string;
}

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
  const [sourceTab, setSourceTab] = useState<SourceTab>('upload');
  const [courseCode, setCourseCode] = useState('');
  const [titleHint, setTitleHint] = useState('');
  const [level, setLevel] = useState('100 Level');
  const [semester, setSemester] = useState('First Semester');
  const [examDate, setExamDate] = useState('');
  const [studyMode, setStudyMode] = useState<StudyMode>('balanced');

  // Upload / Snap Notes state (PDF, .docx, Image/Camera)
  const [uploadedFileName, setUploadedFileName] = useState<string | null>(null);
  const [uploadedFileKind, setUploadedFileKind] = useState<UploadedFileKind | null>(null);
  const [pdfProgress, setPdfProgress] = useState<{ current: number; total: number } | null>(null);
  const [parsingDocx, setParsingDocx] = useState(false);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<number | null>(null);
  const [ocrRunning, setOcrRunning] = useState(false);
  const [imageFileState, setImageFileState] = useState<ImageFileRecord | null>(null);
  const imagePreviewUrlRef = useRef<string | null>(null);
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
      if (imagePreviewUrlRef.current) {
        URL.revokeObjectURL(imagePreviewUrlRef.current);
        imagePreviewUrlRef.current = null;
      }
    };
  }, []);

  // Generation & Integrity state
  const [generating, setGenerating] = useState(false);
  const [integrityWarning, setIntegrityWarning] = useState<string | null>(null);
  const [guidanceNote, setGuidanceNote] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState<string | null>(null);

  const clearUploadedNote = () => {
    if (imagePreviewUrlRef.current) {
      URL.revokeObjectURL(imagePreviewUrlRef.current);
      imagePreviewUrlRef.current = null;
    }
    setUploadedFileName(null);
    setUploadedFileKind(null);
    setImageFileState(null);
    setExtractedChunks([]);
    setPdfProgress(null);
    setOcrProgress(null);
    setOcrRunning(false);
    setStatusNote(null);
    setGuidanceNote(null);
    setIntegrityWarning(null);
  };

  const handlePdfFile = async (file: File) => {
    clearUploadedNote();
    setUploadedFileName(file.name);
    setUploadedFileKind('pdf');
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
        setIntegrityWarning(
          integrity.reason ||
            'Please upload lecture notes or study materials rather than active test or exam papers.'
        );
        setExtractedChunks([]);
        return;
      }
      const chunks = chunkExtractedPages(pages);
      setExtractedChunks(chunks);
      setStatusNote(
        `Ready! Read ${pages.length} page${pages.length === 1 ? '' : 's'} from your PDF.`
      );
    } catch (err) {
      setGuidanceNote(
        toFriendlyError(err, "This PDF couldn't be read—try another PDF or paste your notes under Lecture Text.")
      );
    } finally {
      setPdfProgress(null);
    }
  };

  const handleDocxFile = async (file: File) => {
    clearUploadedNote();
    setUploadedFileName(file.name);
    setUploadedFileKind('docx');
    if (!titleHint) {
      setTitleHint(file.name.replace(/\.docx$/i, '').replace(/[_-]+/g, ' '));
    }
    setParsingDocx(true);
    try {
      const mammothMod: any = await import('mammoth');
      const mammoth =
        typeof mammothMod?.extractRawText === 'function'
          ? mammothMod
          : typeof mammothMod?.default?.extractRawText === 'function'
          ? mammothMod.default
          : (window as any).mammoth;

      if (!mammoth || typeof mammoth.extractRawText !== 'function') {
        throw new Error('Could not open this Word document in your browser.');
      }

      const arrayBuffer = await file.arrayBuffer();
      const result = await mammoth.extractRawText({ arrayBuffer });
      const rawDocxText = (result?.value || '').trim();
      if (!rawDocxText) {
        setGuidanceNote('No readable text found in this Word (.docx) document.');
        setExtractedChunks([]);
        return;
      }
      const integrity = checkExamIntegrity(rawDocxText);
      if (!integrity.allowed) {
        setIntegrityWarning(
          integrity.reason ||
            'Please upload lecture notes or study materials rather than active test or exam papers.'
        );
        setExtractedChunks([]);
        return;
      }
      const chunks = chunkPlainText(rawDocxText);
      setExtractedChunks(chunks);
      setStatusNote('Ready! Your Word document is loaded and ready to turn into a study kit.');
    } catch (err) {
      setGuidanceNote(
        toFriendlyError(err, "This Word document couldn't be read—try another file or paste your notes under Lecture Text.")
      );
    } finally {
      setParsingDocx(false);
    }
  };

  const runOcrOnImage = async (file: File): Promise<SemanticChunk[]> => {
    setOcrRunning(true);
    setOcrProgress(0);
    try {
      const tessMod: any = await import('tesseract.js');
      const Tesseract =
        typeof tessMod?.recognize === 'function'
          ? tessMod
          : typeof tessMod?.default?.recognize === 'function'
          ? tessMod.default
          : (window as any).Tesseract;

      if (!Tesseract || typeof Tesseract.recognize !== 'function') {
        throw new Error('Could not start photo text reading in this browser.');
      }

      const result = await Tesseract.recognize(file, 'eng', {
        logger: (m: { status?: string; progress?: number }) => {
          if (m.status === 'recognizing text' && typeof m.progress === 'number') {
            setOcrProgress(Math.round(m.progress * 100));
          }
        },
      });
      const text = (result?.data?.text || '').trim();
      return text ? chunkPlainText(text) : [];
    } finally {
      setOcrRunning(false);
      setOcrProgress(null);
    }
  };

  const handleImageFile = async (file: File) => {
    clearUploadedNote();
    const previewUrl = URL.createObjectURL(file);
    imagePreviewUrlRef.current = previewUrl;
    const mimeType = file.type || 'image/jpeg';

    setUploadedFileName(file.name);
    setUploadedFileKind('image');
    setImageFileState({
      file,
      mimeType,
      name: file.name,
      previewUrl,
    });

    if (!titleHint) {
      setTitleHint(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
    }

    const activeKey = !offlineMode ? getActiveGeminiApiKey() : '';
    if (activeKey) {
      setExtractedChunks([]);
      setStatusNote(
        'Note photo attached! Click "Create Study Kit" to read your handwriting and equations.'
      );
      return;
    }

    // No AI key saved or offline mode -> read photo text in the browser
    setStatusNote('Reading text from your note photo...');
    try {
      const chunks = await runOcrOnImage(file);
      if (chunks.length === 0) {
        setGuidanceNote(
          'We could not read enough text from this photo. Try a brighter photo, paste notes in Lecture Text, or add a free AI key in Settings ⚙️.'
        );
        setStatusNote(null);
        return;
      }
      const fullText = chunks.map((c) => c.text).join('\n');
      const integrity = checkExamIntegrity(fullText);
      if (!integrity.allowed) {
        setIntegrityWarning(
          integrity.reason ||
            'Please upload lecture notes or study materials rather than active test or exam papers.'
        );
        setExtractedChunks([]);
        return;
      }
      setExtractedChunks(chunks);
      setStatusNote(
        `Read text from your photo (${chunks.length} section${chunks.length === 1 ? '' : 's'})! Click "Create Study Kit" below.`
      );
    } catch (err) {
      setGuidanceNote(
        toFriendlyError(err, "This photo couldn't be read—try a clearer photo or paste your notes under Lecture Text.")
      );
      setStatusNote(null);
    }
  };

  const handleUploadOrSnapFile = async (file: File) => {
    const lowerName = file.name.toLowerCase();
    if (file.type === 'application/pdf' || lowerName.endsWith('.pdf')) {
      await handlePdfFile(file);
      return;
    }
    if (
      file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      lowerName.endsWith('.docx')
    ) {
      await handleDocxFile(file);
      return;
    }
    if (
      file.type.startsWith('image/') ||
      /\.(png|jpe?g|webp|gif|bmp|heic|heif)$/i.test(lowerName)
    ) {
      await handleImageFile(file);
      return;
    }
    setGuidanceNote('Unsupported file format. Please upload a PDF, Word (.docx), or note image.');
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
      setStatusNote(`Audio ready • ${name}. Click "Create Study Kit" below to build your deck!`);
      return;
    }

    setStatusNote(`Audio ready • ${name}. Turning recording into notes...`);
    setTranscribing(true);
    try {
      const base64Audio = await blobToBase64(blob);
      const data = await transcribeAudioClient(base64Audio, mimeType);
      if (data.transcript && data.transcript.trim()) {
        setVoiceTranscript(data.transcript.trim());
        setStatusNote(`Audio transcribed! Review your notes or click "Create Study Kit".`);
      } else {
        setStatusNote(`Audio ready • ${name}. Ready to create your study kit!`);
      }
    } catch {
      // Suppress intermediate transcription errors and keep audio ready for direct generation
      setStatusNote(`Audio ready • ${name}. Click "Create Study Kit" below to build your deck!`);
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
            'Live transcript captured! Review or edit below, or click "Create Study Kit".'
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
    const hasUploadedImage = sourceTab === 'upload' && uploadedFileKind === 'image' && Boolean(imageFileState);

    if (sourceTab === 'audio') {
      if (!hasAudioFile && !hasVoiceTranscript) {
        setGuidanceNote('Please record/upload lecture audio or paste a voice transcript.');
        return;
      }
    } else if (sourceTab === 'upload') {
      const activeKeyForValidation = !offlineMode ? getActiveGeminiApiKey() : '';
      if (hasUploadedImage) {
        if (!activeKeyForValidation && extractedChunks.length === 0) {
          setGuidanceNote(
            'No readable text was detected in this photo. Please try a clearer photo, paste notes in Lecture Text, or add a Gemini key in Settings ⚙️.'
          );
          return;
        }
      } else if (extractedChunks.length === 0) {
        setGuidanceNote('Please upload a PDF, Word doc (.docx), or snap a photo of handwritten notes first.');
        return;
      }
    } else if (sourceTab === 'text') {
      if (!rawText.trim()) {
        setGuidanceNote('Please paste your lecture notes or slide text.');
        return;
      }
    }

    let textChunks: SemanticChunk[] =
      sourceTab === 'upload'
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
    if (combined.trim()) {
      const localIntegrity = checkExamIntegrity(combined);
      if (!localIntegrity.allowed) {
        setIntegrityWarning(
          localIntegrity.reason ||
            'Please upload lecture notes or study materials rather than active test or exam papers.'
        );
        return;
      }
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
        apiFallbackReason = 'No AI key saved';
      } else {
        try {
          if (hasUploadedImage && imageFileState) {
            const base64Image = await blobToBase64(imageFileState.file);
            studyKit = await generateStudyKitWithImageClient(
              base64Image,
              imageFileState.mimeType,
              titleHint.trim() || undefined,
              courseCode.trim() ? courseCode.trim().toUpperCase() : undefined,
              studyMode
            );
          } else if (sourceTab === 'audio' && hasAudioFile && audioFileState && !hasVoiceTranscript) {
            const base64Audio = await blobToBase64(audioFileState.blob);
            studyKit = await generateStudyKitWithAudioClient(
              base64Audio,
              audioFileState.mimeType,
              titleHint.trim() || undefined,
              courseCode.trim() ? courseCode.trim().toUpperCase() : undefined,
              studyMode
            );
          } else {
            studyKit = await generateStudyKitClient(
              textChunks.slice(0, 12),
              titleHint.trim() || undefined,
              courseCode.trim() ? courseCode.trim().toUpperCase() : undefined,
              studyMode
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
        // If Gemini Vision failed on a snapped image and OCR wasn't run yet, extract text with Tesseract.js now
        if (hasUploadedImage && imageFileState && textChunks.length === 0) {
          try {
            const ocrChunks = await runOcrOnImage(imageFileState.file);
            if (ocrChunks.length > 0) {
              textChunks = ocrChunks;
              setExtractedChunks(ocrChunks);
            }
          } catch (ocrErr) {
            console.warn('Backup OCR on image failed:', ocrErr);
          }
        }
        studyKit = generateFallbackStudyKit(
          textChunks,
          titleHint.trim() || undefined,
          courseCode.trim() ? courseCode.trim().toUpperCase() : undefined,
          studyMode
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
        university: defaultUniversity || 'Other / General',
        level,
        semester: semester.trim() || 'First Semester',
        markdownNotes: studyKit.markdown_guide || '',
        examDate: examDate ? new Date(`${examDate}T09:00:00`).toISOString() : undefined,
        sourceType: sourceTab === 'audio' ? 'audio' : uploadedFileKind === 'pdf' ? 'pdf' : 'notes',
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
        studyMode
      );
      const finalCourseCode = (courseCode.trim() || fallbackKit.suggested_course_code || 'GEN-101').toUpperCase();

      await localDb.decks.add({
        id: deckId,
        title: fallbackKit.title,
        courseCode: finalCourseCode,
        university: defaultUniversity || 'Other / General',
        level,
        semester: semester.trim() || 'First Semester',
        markdownNotes: fallbackKit.markdown_guide,
        examDate: examDate ? new Date(`${examDate}T09:00:00`).toISOString() : undefined,
        sourceType: sourceTab === 'audio' ? 'audio' : uploadedFileKind === 'pdf' ? 'pdf' : 'notes',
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
          Upload a PDF or Word doc, snap handwritten notes, paste class notes, or record a voice memo. StudyPal turns your material into a clear study guide, 15–25 flashcards, and a 10-question practice quiz saved offline automatically.
        </p>
      </div>

      <form onSubmit={(e) => void handleGenerate(e)} className="space-y-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 sm:p-6 space-y-6">
          {/* Input Source & Reasoning Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  { id: 'upload', label: 'Upload / Snap Notes', icon: Upload },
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

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/80">
              <button
                type="button"
                aria-pressed={studyMode === 'balanced'}
                onClick={() => setStudyMode('balanced')}
                className={`inline-flex items-center gap-1.5 px-3.5 min-h-[36px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  studyMode === 'balanced'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                Balanced Study Kit
              </button>
              <button
                type="button"
                aria-pressed={studyMode === 'math_science'}
                onClick={() => setStudyMode('math_science')}
                className={`inline-flex items-center gap-1.5 px-3.5 min-h-[36px] text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                  studyMode === 'math_science'
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                <Sigma className="w-3.5 h-3.5" />
                Math &amp; Science Formulas
              </button>
            </div>
          </div>

          {studyMode === 'math_science' && (
            <div className="flex items-center gap-2 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2">
              <Sigma className="w-3.5 h-3.5 text-slate-900 shrink-0" />
              <span>
                <strong className="font-semibold text-slate-900">Math &amp; Science Formulas Mode:</strong>{' '}
                Highlights equations, laws, theorems, units, chemical formulas, and calculation flashcards with crisp mathematical notation.
              </span>
            </div>
          )}

          {/* Input Option 1: Upload / Snap Notes (PDF, Word .docx, Photo / Camera) */}
          {sourceTab === 'upload' && (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingOver(true);
              }}
              onDragLeave={() => setIsDraggingOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingOver(false);
                const file = e.dataTransfer.files?.[0];
                if (file) {
                  void handleUploadOrSnapFile(file);
                }
              }}
              className={`border border-dashed rounded-xl p-6 sm:p-8 text-center space-y-4 transition-colors ${
                isDraggingOver
                  ? 'border-sky-500 bg-sky-50/60'
                  : 'border-slate-300 bg-slate-50/70'
              }`}
            >
              {imageFileState ? (
                <div className="flex flex-col items-center gap-3">
                  <div className="relative inline-block">
                    <img
                      src={imageFileState.previewUrl}
                      alt="Snapped handwritten note preview"
                      className="w-28 h-28 object-cover rounded-lg border border-slate-200 shadow-xs bg-white"
                    />
                    <button
                      type="button"
                      onClick={clearUploadedNote}
                      aria-label="Remove uploaded file or photo"
                      className="absolute -top-2 -right-2 w-6 h-6 rounded-full bg-slate-900 text-white flex items-center justify-center hover:bg-slate-700 shadow-xs cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-sm font-medium text-slate-900">{uploadedFileName}</p>
                </div>
              ) : (
                <>
                  <Upload className="w-6 h-6 text-slate-500 mx-auto" />
                  <div className="space-y-1">
                    <p className="text-sm font-medium text-slate-900">
                      {uploadedFileName
                        ? uploadedFileName
                        : 'Drag & drop a PDF, Word doc (.docx), or note photo'}
                    </p>
                    <p className="text-xs text-slate-500">
                      Drop a PDF, Word doc (.docx), or snap a photo of handwritten notes — processed privately on your device.
                    </p>
                  </div>
                </>
              )}

              <div className="flex flex-wrap items-center justify-center gap-2.5">
                <label className="inline-flex items-center gap-2 px-4 min-h-[42px] text-xs font-semibold text-slate-800 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer">
                  <Upload className="w-3.5 h-3.5 text-slate-500" />
                  Choose File (.pdf, .docx, image)
                  <input
                    type="file"
                    accept=".pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/*"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        void handleUploadOrSnapFile(file);
                        e.target.value = '';
                      }
                    }}
                  />
                </label>

                <label className="inline-flex items-center gap-2 px-4 min-h-[42px] text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 cursor-pointer">
                  <Camera className="w-3.5 h-3.5" />
                  📷 Snap Handwritten Note
                  <input
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) {
                        void handleUploadOrSnapFile(file);
                        e.target.value = '';
                      }
                    }}
                  />
                </label>

                {uploadedFileName && !imageFileState && (
                  <button
                    type="button"
                    onClick={clearUploadedNote}
                    className="text-xs text-slate-500 hover:text-slate-900 underline px-2 cursor-pointer"
                  >
                    Clear file
                  </button>
                )}
              </div>

              {parsingDocx && (
                <p className="inline-flex items-center gap-2 text-xs font-mono-tabular text-sky-700">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Reading your Word document...
                </p>
              )}

              {pdfProgress && (
                <p className="text-xs font-mono-tabular text-sky-700">
                  Reading page {pdfProgress.current} of {pdfProgress.total}...
                </p>
              )}

              {ocrRunning && (
                <div className="max-w-xs mx-auto space-y-1.5 pt-1">
                  <p className="inline-flex items-center gap-2 text-xs font-mono-tabular text-sky-700">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Reading text from photo... {ocrProgress ?? 0}%
                  </p>
                  <div className="w-full h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-sky-600 transition-all duration-150"
                      style={{ width: `${ocrProgress ?? 0}%` }}
                    />
                  </div>
                </div>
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
                  Turning your recording into notes...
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
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Course Code (optional)
              </label>
              <input
                type="text"
                maxLength={24}
                value={courseCode}
                onChange={(e) => setCourseCode(e.target.value)}
                placeholder="e.g. GNS 101"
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
                Year / Level
              </label>
              <select
                value={level}
                onChange={(e) => setLevel(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              >
                {PUBLISH_LEVEL_OPTIONS.map((lvl) => (
                  <option key={lvl} value={lvl}>
                    {lvl}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Semester
              </label>
              <select
                value={semester}
                onChange={(e) => setSemester(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500/30"
              >
                {SEMESTER_OPTIONS.map((sem) => (
                  <option key={sem} value={sem}>
                    {sem}
                  </option>
                ))}
              </select>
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
                <p className="font-semibold">Study Materials Only</p>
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
                ? `Offline Mode (${studyMode === 'math_science' ? 'Math & Science Formulas' : 'Balanced Study Kit'}) · Saved privately on your device`
                : `${studyMode === 'math_science' ? 'Math & Science Formulas' : 'Balanced Study Kit'} · Saved privately (never shared without your permission)`}
            </span>
            <button
              type="submit"
              disabled={generating || transcribing || ocrRunning || parsingDocx || (isRecording && !voiceTranscript.trim())}
              className="inline-flex items-center justify-center gap-2 px-5 min-h-[44px] text-sm font-semibold text-white bg-sky-600 rounded-lg hover:bg-sky-700 disabled:opacity-50 transition-colors whitespace-nowrap cursor-pointer"
            >
              {generating && <Loader2 className="w-4 h-4 animate-spin" />}
              {generating ? 'Creating Study Kit...' : 'Create Study Kit'}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
