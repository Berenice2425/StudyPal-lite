import type { GeneratedStudyKitDTO, AnswerRubricDTO, StudyMode } from '../shared/schemas';

export function isValidApiKey(key: string | null | undefined): boolean {
  if (!key) return false;
  const trimmed = key.trim();
  return trimmed.startsWith('AIza') || trimmed.startsWith('AQ.');
}

/**
 * Returns the user's active Gemini API key from localStorage ('studypal_gemini_api_key').
 * Strict priority:
 * 1. localStorage 'studypal_gemini_api_key' (trimmed)
 * 2. legacy migration from 'studypal_custom_ai_key' (migrates to studypal_gemini_api_key)
 * 3. import.meta.env.VITE_GEMINI_API_KEY
 * NEVER reads process.env.API_KEY to avoid restricted AI Studio proxy tokens.
 */
export function getActiveGeminiApiKey(): string {
  try {
    const raw = localStorage.getItem('studypal_gemini_api_key');
    if (raw) {
      const trimmed = raw.trim();
      if (isValidApiKey(trimmed)) {
        return trimmed;
      }
    }

    // Migration fallback for legacy key
    const legacy = localStorage.getItem('studypal_custom_ai_key');
    if (legacy) {
      const trimmedLegacy = legacy.trim();
      if (isValidApiKey(trimmedLegacy)) {
        localStorage.setItem('studypal_gemini_api_key', trimmedLegacy);
        localStorage.removeItem('studypal_custom_ai_key');
        return trimmedLegacy;
      }
    }
  } catch {}

  try {
    const envKey = import.meta.env.VITE_GEMINI_API_KEY;
    if (envKey && typeof envKey === 'string') {
      const trimmed = envKey.trim();
      if (isValidApiKey(trimmed)) {
        return trimmed;
      }
    }
  } catch {}

  return '';
}

export function createBrowserAiClient(): any {
  const apiKey = getActiveGeminiApiKey();
  if (!apiKey || (!apiKey.startsWith('AIza') && !apiKey.startsWith('AQ.'))) {
    throw new Error('Please paste a valid Gemini API key (starts with AQ. or AIza...) in Settings (⚙️).');
  }
  return { apiKey };
}

export async function safeResponseJson(res: Response): Promise<any> {
  const text = await res.text();
  if (!text || !text.trim()) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    return { error: text || 'Invalid response from server.' };
  }
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = reader.result as string;
      const base64 = dataUrl.split(',')[1] || '';
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

export function cleanJsonText(raw: string): string {
  let cleaned = raw.trim();
  // Strip markdown ```json ... ``` code fences if present
  if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```(?:json)?\s*\n?/, '').replace(/\n?```\s*$/, '').trim();
  }
  return cleaned;
}

export function safeParseJson<T>(raw: string, fallback: T): T {
  const cleaned = cleanJsonText(raw);
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // Gemini occasionally emits single backslashes in LaTeX (e.g. \frac, \sum) inside JSON strings.
    try {
      const escapedLatex = cleaned.replace(/\\(?!["\\/bfnrtu])/g, '\\\\');
      return JSON.parse(escapedLatex) as T;
    } catch (err) {
      console.warn('Failed to parse JSON response from Gemini:', err, raw);
      return fallback;
    }
  }
}

export interface GeminiPart {
  text?: string;
  inline_data?: {
    mime_type: string;
    data: string;
  };
}

/**
 * Direct browser REST call to Google Generative Language API.
 * Bypasses SDK proxy tokens, working reliably in AI Studio preview and Cloudflare Pages.
 * Automatically retries with gemini-2.0-flash if gemini-2.5-flash returns 404.
 * If AQ. key returns 400 or 403 on generativelanguage, automatically retries aiplatform.googleapis.com.
 */
export async function callGeminiRestApi(
  parts: GeminiPart[],
  systemInstructionText?: string,
  primaryModel: string = 'gemini-2.5-flash'
): Promise<string> {
  const apiKey = getActiveGeminiApiKey();
  if (!apiKey || (!apiKey.startsWith('AIza') && !apiKey.startsWith('AQ.'))) {
    throw new Error('Please paste a valid Gemini API key (starts with AQ. or AIza...) in Settings (⚙️).');
  }

  const payload: any = {
    contents: [
      {
        parts,
      },
    ],
    generationConfig: {
      responseMimeType: 'application/json',
    },
  };

  if (systemInstructionText && systemInstructionText.trim()) {
    payload.systemInstruction = {
      parts: [{ text: systemInstructionText.trim() }],
    };
  }

  const makeRequest = async (endpoint: 'generativelanguage' | 'aiplatform', model: string) => {
    const url =
      endpoint === 'aiplatform'
        ? `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`
        : `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`;

    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    });
  };

  let res: Response;
  const isAqKey = apiKey.startsWith('AQ.');

  if (isAqKey) {
    // For AQ. keys: call aiplatform FIRST (never call generativelanguage for AQ. keys, so PROXY_GENERATION_DISABLED never appears).
    try {
      res = await makeRequest('aiplatform', primaryModel);
      if (res.status === 404 && primaryModel !== 'gemini-2.0-flash') {
        const fbRes = await makeRequest('aiplatform', 'gemini-2.0-flash');
        if (fbRes.ok || fbRes.status !== 404) {
          res = fbRes;
        }
      }
    } catch {
      res = await makeRequest('aiplatform', 'gemini-2.0-flash');
    }
  } else {
    // For AIza keys: call generativelanguage FIRST.
    try {
      res = await makeRequest('generativelanguage', primaryModel);
      if (res.status === 404 && primaryModel !== 'gemini-2.0-flash') {
        const fbRes = await makeRequest('generativelanguage', 'gemini-2.0-flash');
        if (fbRes.ok || fbRes.status !== 404) {
          res = fbRes;
        }
      }
    } catch {
      res = await makeRequest('generativelanguage', 'gemini-2.0-flash');
    }
  }

  if (!res.ok) {
    let errorMessage = `API error ${res.status}: ${res.statusText}`;
    try {
      const errorData = await res.json();
      if (errorData?.error?.message) {
        errorMessage = errorData.error.message;
      }
    } catch {
      // Fallback to HTTP status text
    }
    throw new Error(errorMessage);
  }

  const data = await res.json();
  const partsList = data?.candidates?.[0]?.content?.parts;
  const candidateText = Array.isArray(partsList)
    ? partsList.map((p: any) => (typeof p?.text === 'string' ? p.text : '')).join('')
    : '';
  if (!candidateText.trim()) {
    throw new Error('Gemini API did not return any candidate text.');
  }

  return candidateText;
}

/**
 * Normalizes study kit output with guaranteed fallback defaults for all properties.
 */
export function normalizeStudyKit(
  data: any,
  titleHint?: string,
  courseCode?: string
): GeneratedStudyKitDTO {
  const resolvedCourse = (
    courseCode ||
    data?.suggested_course_code ||
    data?.course_code ||
    'GEN-101'
  ).toUpperCase();

  const title =
    data?.title ||
    titleHint ||
    `${resolvedCourse} Grounded Study Kit`;

  const suggested_course_code = resolvedCourse;

  const markdown_guide =
    data?.markdown_guide ||
    data?.markdownNotes ||
    data?.notes ||
    `## ${title}\n\nComprehensive academic study guide and core lecture notes.`;

  const rawCards = Array.isArray(data?.flashcards) ? data.flashcards : [];
  const flashcards = rawCards.map((c: any, idx: number) => ({
    id: String(c?.id || `card-${idx + 1}`),
    front: String(c?.front || `Active Recall Concept ${idx + 1}`),
    back: String(c?.back || 'Detailed academic definition and explanation.'),
    source_reference: String(c?.source_reference || c?.sourceReference || 'Lecture Material'),
    source_page: typeof c?.source_page === 'number' ? c.source_page : (typeof c?.sourcePage === 'number' ? c.sourcePage : 1),
    difficulty_tag: (
      c?.difficulty_tag === 'conceptual' || c?.difficulty_tag === 'application' || c?.difficulty_tag === 'foundational'
        ? c.difficulty_tag
        : 'foundational'
    ) as 'foundational' | 'application' | 'conceptual',
  }));

  const rawQuiz = Array.isArray(data?.quiz) ? data.quiz : [];
  const quiz = rawQuiz.map((q: any, idx: number) => {
    const rawOptions = Array.isArray(q?.options) && q.options.length >= 2
      ? q.options.map(String)
      : ['Option A', 'Option B', 'Option C', 'Option D'];

    let correct_index = 0;
    if (typeof q?.correct_index === 'number' && q.correct_index >= 0 && q.correct_index < rawOptions.length) {
      correct_index = q.correct_index;
    } else if (typeof q?.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < rawOptions.length) {
      correct_index = q.correctIndex;
    }

    return {
      question: String(q?.question || `Practice Question ${idx + 1}`),
      options: rawOptions,
      correct_index,
      explanation: String(q?.explanation || 'Refer to the lecture study guide for detailed reasoning.'),
      source_reference: String(q?.source_reference || q?.sourceReference || 'Lecture Material'),
      source_page: typeof q?.source_page === 'number' ? q.source_page : (typeof q?.sourcePage === 'number' ? q.sourcePage : 1),
    };
  });

  return {
    title,
    suggested_course_code,
    markdown_guide,
    flashcards,
    quiz,
  };
}

function buildStudyKitSystemInstruction(
  studyMode: StudyMode,
  sourceKind: 'text' | 'audio' | 'image'
): string {
  const sourceNoun =
    sourceKind === 'audio'
      ? 'audio lecture'
      : sourceKind === 'image'
      ? 'image of lecture notes or handwritten study pages'
      : 'lecture material';

  const imageExtraRules =
    sourceKind === 'image'
      ? `
- Carefully transcribe and interpret ALL handwritten text, whiteboard notes, diagrams, chemical structures, and mathematical equations visible in the image before building the study kit.`
      : '';

  const mathScienceRules =
    studyMode === 'math_science'
      ? `
- MATH & SCIENCE FORMULAS MODE ACTIVE:
  - Prioritize extracting ALL equations, physical/mathematical laws, theorems, constants, SI units, chemical formulas/reactions, and step-by-step derivations from the ${sourceNoun}.
  - Format EVERY mathematical expression, variable, exponent, subscript, and chemical formula in clean LaTeX ($...$ for inline math like $H_2O$, $F = ma$, $x^2$, and $$...$$ for standalone display equations). Escape backslashes properly inside JSON strings (e.g., \\\\frac{1}{2}mv^2).
  - Create Formula & Calculation-Application flashcards: use prompts like "Formula / Law for [Concept]" or quantitative problem-solving prompts on the front, and put the LaTeX equation + variable definitions + units/conditions on the back.
  - Make Practice Quiz questions focus on formula selection, calculation steps, unit/dimensional analysis, theorems, and variable relationships, with LaTeX-formatted options and step-by-step explanations.
  - Structure markdown_guide with dedicated sections for "## Core Equations & Laws" (using $$...$$ display blocks), "## Variables, Units & Chemical Formulas", and "## Step-by-Step Derivations & Applications".`
      : `
- BALANCED STUDY KIT MODE:
  - Balance conceptual overviews, definitions, key takeaways, processes, and formulas (using $...$ / $$...$$ LaTeX wherever math or science symbols appear).`;

  return `You are StudyPal, an expert academic AI study companion. Your task is to analyze the provided ${sourceNoun} and generate a comprehensive, grounded study kit in valid JSON format.
Rules:
- Generate 15 to 25 high-quality active-recall flashcards grounded strictly in the ${sourceNoun}.
- Generate exactly 10 multiple-choice questions with 4 options each, correct_index (0-3), and grounded citations.
- Provide a clean Markdown study guide summarizing core concepts. For equations, variables, or chemical formulas, use clean LaTeX math ($...$ inline and $$...$$ display).${imageExtraRules}${mathScienceRules}
- Do not hallucinate external facts.

You MUST return a JSON object with this EXACT structure:
{
  "title": "string",
  "suggested_course_code": "string",
  "markdown_guide": "string (Markdown with LaTeX)",
  "flashcards": [
    {
      "id": "string",
      "front": "string",
      "back": "string",
      "source_reference": "string",
      "source_page": 1,
      "difficulty_tag": "foundational"
    }
  ],
  "quiz": [
    {
      "question": "string",
      "options": ["string", "string", "string", "string"],
      "correct_index": 0,
      "explanation": "string",
      "source_reference": "string",
      "source_page": 1
    }
  ]
}`;
}

export async function generateStudyKitClient(
  chunks: { pageNumber: number; text: string }[],
  titleHint?: string,
  courseCode?: string,
  studyMode: StudyMode = 'balanced'
): Promise<GeneratedStudyKitDTO> {
  const combinedText = chunks
    .map((c) => `[Slide/Page ${c.pageNumber}]\n${c.text}`)
    .join('\n\n');

  const systemInstruction = buildStudyKitSystemInstruction(studyMode, 'text');

  const prompt = `Analyze these lecture chunks and generate the study kit JSON.
Title hint: ${titleHint || 'None'}
Course code hint: ${courseCode || 'None'}
Study Mode: ${studyMode === 'math_science' ? 'math_science (Prioritize equations, laws, theorems, units, chemical formulas, LaTeX math, and calculation problems)' : 'balanced'}

Lecture Chunks:
${combinedText.slice(0, 24000)}`;

  const parts: GeminiPart[] = [{ text: prompt }];
  const rawText = await callGeminiRestApi(parts, systemInstruction, 'gemini-2.5-flash');
  const parsed = safeParseJson<any>(rawText, null);
  if (!parsed || (!Array.isArray(parsed.flashcards) && !parsed.markdown_guide)) {
    throw new Error('Gemini returned an invalid or empty JSON response.');
  }
  return normalizeStudyKit(parsed, titleHint, courseCode);
}

export async function generateStudyKitWithImageClient(
  base64Image: string,
  mimeType: string,
  titleHint?: string,
  courseCode?: string,
  studyMode: StudyMode = 'balanced'
): Promise<GeneratedStudyKitDTO> {
  const systemInstruction = buildStudyKitSystemInstruction(studyMode, 'image');

  const prompt = `Read this photo of handwritten or printed lecture notes, diagrams, and equations, and generate the grounded study kit JSON.
Title hint: ${titleHint || 'None'}
Course code hint: ${courseCode || 'None'}
Study Mode: ${studyMode === 'math_science' ? 'math_science (Prioritize equations, laws, theorems, units, chemical formulas, LaTeX math, and step-by-step worked solutions)' : 'balanced'}`;

  const parts: GeminiPart[] = [
    {
      inline_data: {
        mime_type: mimeType || 'image/jpeg',
        data: base64Image,
      },
    },
    {
      text: prompt,
    },
  ];

  const rawText = await callGeminiRestApi(parts, systemInstruction, 'gemini-2.5-flash');
  const parsed = safeParseJson<any>(rawText, null);
  if (!parsed || (!Array.isArray(parsed.flashcards) && !parsed.markdown_guide)) {
    throw new Error('Gemini returned an invalid or empty JSON response for image.');
  }
  return normalizeStudyKit(parsed, titleHint, courseCode);
}

export async function generateStudyKitWithAudioClient(
  base64Audio: string,
  mimeType: string,
  titleHint?: string,
  courseCode?: string,
  studyMode: StudyMode = 'balanced'
): Promise<GeneratedStudyKitDTO> {
  const systemInstruction = buildStudyKitSystemInstruction(studyMode, 'audio');

  const prompt = `Listen to this lecture audio recording and generate the study kit JSON.
Title hint: ${titleHint || 'None'}
Course code hint: ${courseCode || 'None'}
Study Mode: ${studyMode === 'math_science' ? 'math_science (Prioritize equations, laws, theorems, units, chemical formulas, LaTeX math, and calculation problems)' : 'balanced'}`;

  const parts: GeminiPart[] = [
    {
      inline_data: {
        mime_type: mimeType || 'audio/webm',
        data: base64Audio,
      },
    },
    {
      text: prompt,
    },
  ];

  const rawText = await callGeminiRestApi(parts, systemInstruction, 'gemini-2.5-flash');
  const parsed = safeParseJson<any>(rawText, null);
  if (!parsed || (!Array.isArray(parsed.flashcards) && !parsed.markdown_guide)) {
    throw new Error('Gemini returned an invalid or empty JSON response for audio.');
  }
  return normalizeStudyKit(parsed, titleHint, courseCode);
}

export async function transcribeAudioClient(
  base64Audio: string,
  mimeType: string
): Promise<{ transcript: string }> {
  const parts: GeminiPart[] = [
    {
      inline_data: {
        mime_type: mimeType || 'audio/webm',
        data: base64Audio,
      },
    },
    {
      text: 'Transcribe this lecture recording accurately into clean academic notes. Return JSON with format { "transcript": "..." }',
    },
  ];

  const rawText = await callGeminiRestApi(
    parts,
    'You are an expert academic lecture transcriber. Return JSON only: { "transcript": "..." }',
    'gemini-2.5-flash'
  );

  const parsed = safeParseJson<any>(rawText, {});
  const transcript =
    parsed?.transcript ||
    parsed?.text ||
    (typeof parsed === 'string' ? parsed : '') ||
    cleanJsonText(rawText);

  return { transcript: transcript.trim() };
}

export async function qualityCheckClient(
  questionTitle: string,
  questionBody: string,
  answerBody: string
): Promise<AnswerRubricDTO> {
  const systemInstruction = `You are StudyPal's AI Peer Answer Reviewer. Evaluate the submitted peer answer for clarity, accuracy, and relevance to the question on a scale of 1 to 10. Answers scoring below 6/10 or lacking substance must be blocked with constructive feedback.
Return a JSON object with:
{
  "clarityScore": number (1-10),
  "accuracyScore": number (1-10),
  "relevanceScore": number (1-10),
  "aiQualityScore": number (1-10),
  "isRelevant": boolean,
  "isSubstantive": boolean,
  "passed": boolean,
  "feedback": "string"
}`;

  const prompt = `Question Title: ${questionTitle}
Question Details: ${questionBody}

Proposed Peer Answer:
${answerBody}

Evaluate and return JSON matching the rubric schema.`;

  const parts: GeminiPart[] = [{ text: prompt }];
  const rawText = await callGeminiRestApi(parts, systemInstruction, 'gemini-2.5-flash');
  const parsed = safeParseJson<any>(rawText, {});

  return {
    clarityScore: typeof parsed?.clarityScore === 'number' ? parsed.clarityScore : 8,
    accuracyScore: typeof parsed?.accuracyScore === 'number' ? parsed.accuracyScore : 8,
    relevanceScore: typeof parsed?.relevanceScore === 'number' ? parsed.relevanceScore : 8,
    aiQualityScore: typeof parsed?.aiQualityScore === 'number' ? parsed.aiQualityScore : 8,
    isRelevant: typeof parsed?.isRelevant === 'boolean' ? parsed.isRelevant : true,
    isSubstantive: typeof parsed?.isSubstantive === 'boolean' ? parsed.isSubstantive : true,
    passed: typeof parsed?.passed === 'boolean' ? parsed.passed : true,
    feedback: String(parsed?.feedback || 'Peer response reviewed.'),
  };
}
