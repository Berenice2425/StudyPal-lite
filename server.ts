import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { z } from 'zod';
import {
  AcademicIntegrityResultSchema,
  AnswerRubricSchema,
  checkExamIntegrity,
  GeneratedStudyKitSchema,
  type GeneratedStudyKitDTO,
} from './src/shared/schemas.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured in environment secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isTransientAiError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  const status = (err as { status?: number })?.status;
  if (status === 429 || status === 500 || status === 503 || status === 504) {
    return true;
  }
  return /503|429|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|timeout|ECONNRESET|ETIMEDOUT/i.test(
    message
  );
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`UPSTREAM_TIMEOUT after ${timeoutMs}ms`));
    }, timeoutMs);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function generateContentWithRetry(
  ai: GoogleGenAI,
  params: Parameters<GoogleGenAI['models']['generateContent']>[0],
  options: { maxAttempts?: number; timeoutMs?: number } = {}
) {
  const maxAttempts = options.maxAttempts ?? 2;
  const timeoutMs = options.timeoutMs ?? 20000;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await withTimeout(ai.models.generateContent(params), timeoutMs);
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts && isTransientAiError(err)) {
        await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
        continue;
      }
      break;
    }
  }

  if (isTransientAiError(lastError) && params.model === 'gemini-4-hydrogen') {
    try {
      return await withTimeout(
        ai.models.generateContent({
          ...params,
          model: 'gemini-3.5-flash-lite',
        }),
        timeoutMs
      );
    } catch (fallbackErr) {
      lastError = fallbackErr;
    }
  }

  throw lastError;
}

function formatAiHttpError(err: unknown, fallbackMessage: string): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  if (/503|UNAVAILABLE|UPSTREAM_TIMEOUT|high demand|overloaded/i.test(raw)) {
    return {
      status: 503,
      message: 'The Gemini AI service is temporarily experiencing high demand. Please retry in a few seconds, or toggle Offline Only mode in the header.',
    };
  }
  if (/429|RESOURCE_EXHAUSTED/i.test(raw)) {
    return {
      status: 429,
      message: 'AI rate limit reached temporarily. Please wait a moment before retrying.',
    };
  }
  if (/GEMINI_API_KEY|API_KEY_INVALID|PERMISSION_DENIED/i.test(raw)) {
    return {
      status: 500,
      message: 'Gemini API key is missing or invalid in Settings > Secrets.',
    };
  }
  return {
    status: 500,
    message: raw || fallbackMessage,
  };
}

// In-memory SHA-256 deduplication cache for identical lecture inputs
const studyKitCache = new Map<string, GeneratedStudyKitDTO>();

const GenerateRequestSchema = z.object({
  chunks: z
    .array(
      z.object({
        pageNumber: z.number().int().min(1),
        text: z.string().min(10).max(16000),
      })
    )
    .min(1)
    .max(24),
  titleHint: z.string().max(140).optional(),
  courseCode: z.string().max(24).optional(),
  mode: z.enum(['standard', 'stem_reasoning']).default('standard'),
});

const TranscribeRequestSchema = z.object({
  base64Audio: z.string().min(100),
  mimeType: z.string().min(3).max(80),
});

const QualityCheckRequestSchema = z.object({
  questionTitle: z.string().min(3).max(200),
  questionBody: z.string().min(5).max(10000),
  answerBody: z.string().min(5).max(10000),
});

const PayoutWebhookRequestSchema = z.object({
  questionId: z.string().min(1).max(128),
  txRef: z.string().min(4).max(100),
  provider: z.enum(['reloadly', 'tremendous']),
  amountCents: z.number().int().positive().max(50000),
  platformFeeCents: z.number().int().min(0).max(10000),
  currency: z.enum(['USD', 'NGN', 'EUR', 'GBP']),
  payerId: z.string().min(1).max(128),
  winnerId: z.string().min(1).max(128),
  winnerName: z.string().min(1).max(80),
  recipientContact: z.string().max(160).optional(),
});

const INTEGRITY_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    is_violation: {
      type: Type.BOOLEAN,
      description:
        'True if the input is a live graded exam/proctored test paper or asks the AI to solve/give answers to a graded test.',
    },
    violation_type: {
      type: Type.STRING,
      description: 'One of: none, live_exam, cheating_request',
    },
    reason: {
      type: Type.STRING,
      description: 'Clear 1-2 sentence explanation for the student.',
    },
  },
  required: ['is_violation', 'violation_type', 'reason'],
};

const STUDY_KIT_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    title: { type: Type.STRING, description: 'Concise study kit title.' },
    suggested_course_code: {
      type: Type.STRING,
      description: 'Short uppercase course code such as BIO-101, CSC-201, MATH-204.',
    },
    markdown_guide: {
      type: Type.STRING,
      description:
        'Clean, well-structured Markdown study guide summarizing all key concepts, with LaTeX math ($...$ inline and $$...$$ display) where formulas apply.',
    },
    flashcards: {
      type: Type.ARRAY,
      description: 'Exactly 15 to 25 active-recall flashcards grounded strictly in the input text.',
      items: {
        type: Type.OBJECT,
        properties: {
          id: { type: Type.STRING, description: 'Unique short card identifier such as fc-1.' },
          front: { type: Type.STRING, description: 'Clear active-recall prompt.' },
          back: { type: Type.STRING, description: 'Accurate, concise answer grounded strictly in the source text.' },
          source_reference: {
            type: Type.STRING,
            description: 'Specific citation such as "Slide 14 · Glycolysis" or "Page 3 · Section 2".',
          },
          source_page: { type: Type.INTEGER, description: 'Integer page or slide number from [Slide/Page N].' },
          difficulty_tag: {
            type: Type.STRING,
            description: 'One of: foundational, conceptual, application',
          },
        },
        required: ['id', 'front', 'back', 'source_reference', 'source_page', 'difficulty_tag'],
      },
    },
    quiz: {
      type: Type.ARRAY,
      description: 'Exactly 10 multiple-choice practice questions grounded strictly in the input text.',
      items: {
        type: Type.OBJECT,
        properties: {
          question: { type: Type.STRING, description: 'Multiple-choice exam practice question.' },
          options: {
            type: Type.ARRAY,
            items: { type: Type.STRING },
            description: 'Exactly 4 distinct answer choices.',
          },
          correct_index: { type: Type.INTEGER, description: '0-based index (0..3) of the correct choice.' },
          explanation: { type: Type.STRING, description: 'Brief grounded explanation.' },
          source_reference: {
            type: Type.STRING,
            description: 'Specific citation such as "Slide 19 · Krebs Cycle".',
          },
          source_page: { type: Type.INTEGER, description: 'Integer page or slide number from [Slide/Page N].' },
        },
        required: ['question', 'options', 'correct_index', 'explanation', 'source_reference', 'source_page'],
      },
    },
  },
  required: ['title', 'suggested_course_code', 'markdown_guide', 'flashcards', 'quiz'],
};

const RUBRIC_RESPONSE_SCHEMA = {
  type: Type.OBJECT,
  properties: {
    clarityScore: {
      type: Type.INTEGER,
      description: 'Integer score from 1 to 10 evaluating clarity and step-by-step readability.',
    },
    accuracyScore: {
      type: Type.INTEGER,
      description: 'Integer score from 1 to 10 evaluating conceptual accuracy.',
    },
    relevanceScore: {
      type: Type.INTEGER,
      description: 'Integer score from 1 to 10 evaluating direct relevance to the question asked.',
    },
    isRelevant: { type: Type.BOOLEAN, description: 'True if the answer directly addresses the question.' },
    isSubstantive: {
      type: Type.BOOLEAN,
      description: 'True if the answer provides genuine explanation rather than spam or a low-effort one-line guess.',
    },
    feedback: {
      type: Type.STRING,
      description: 'Concise 1-2 sentence constructive rubric feedback explaining strengths or how to improve.',
    },
  },
  required: ['clarityScore', 'accuracyScore', 'relevanceScore', 'isRelevant', 'isSubstantive', 'feedback'],
};

async function evaluateAcademicIntegrity(
  ai: GoogleGenAI,
  sampleText: string
): Promise<{ allowed: boolean; violationType?: string; reason?: string }> {
  // Fast deterministic pre-filter
  const quickCheck = checkExamIntegrity(sampleText);
  if (!quickCheck.allowed) {
    return {
      allowed: false,
      violationType: 'live_exam',
      reason: quickCheck.reason,
    };
  }

  // Model-based UC2 Academic Integrity Evaluation using gemini-3.1-flash-lite (MINIMAL thinking for fast classification)
  const integrityPrompt = [
    'Evaluate the following student input for Academic Integrity before generating study materials.',
    'Flag is_violation = true ONLY if the input is clearly: (a) a live/proctored/confidential graded exam paper with instructions not to distribute or active exam headers, OR (b) an explicit cheating request asking the AI to give answers to a live graded test/exam/quiz without studying notes.',
    'Legitimate lecture slides, textbook excerpts, study guides, syllabus outlines, and student class notes MUST have is_violation = false.',
    '',
    'Input sample:',
    sampleText.slice(0, 6000),
  ].join('\n');

  const response = await generateContentWithRetry(
    ai,
    {
      model: 'gemini-3.5-flash-lite',
      contents: integrityPrompt,
      config: {
        systemInstruction:
          'You are StudyPal Academic Integrity Guard (UC2). Allow legitimate study notes and lecture slides; block live graded exams and cheating requests.',
        responseMimeType: 'application/json',
        responseSchema: INTEGRITY_RESPONSE_SCHEMA,
        thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
      },
    },
    { maxAttempts: 2, timeoutMs: 8000 }
  );

  try {
    const parsed = AcademicIntegrityResultSchema.safeParse(JSON.parse((response.text ?? '{}').trim()));
    if (parsed.success && parsed.data.is_violation) {
      return {
        allowed: false,
        violationType: parsed.data.violation_type,
        reason: `Academic Integrity Warning: ${parsed.data.reason}`,
      };
    }
  } catch {
    // Fall through if integrity JSON parse failed after deterministic check passed
  }

  return { allowed: true };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post('/api/ai/generate-study-kit', async (req, res) => {
    try {
      const parsedBody = GenerateRequestSchema.safeParse(req.body);
      if (!parsedBody.success) {
        return res.status(400).json({ error: 'Invalid lecture payload.', details: parsedBody.error.flatten() });
      }

      const { chunks, titleHint, courseCode, mode } = parsedBody.data;
      const combinedText = chunks.map((c) => `[Slide/Page ${c.pageNumber}]\n${c.text}`).join('\n\n---\n\n');

      const ai = getAiClient();

      // UC2: Academic Integrity Filter
      const integrity = await evaluateAcademicIntegrity(ai, combinedText);
      if (!integrity.allowed) {
        return res.status(422).json({
          error: integrity.reason,
          academicIntegrityBlocked: true,
          violationType: integrity.violationType ?? 'cheating_request',
        });
      }

      // SHA-256 Deduplication Cache
      const contentHash = crypto
        .createHash('sha256')
        .update(`gemini-3.5-flash-lite:${mode}:${combinedText.trim()}`)
        .digest('hex');

      const cachedKit = studyKitCache.get(contentHash);
      if (cachedKit) {
        return res.json({ studyKit: cachedKit, cached: true, contentHash });
      }

      // UC3: Grounded Study Kit Generator using gemini-4-hydrogen
      const systemInstruction = [
        'You are StudyPal, an open-source privacy-first academic study synthesizer.',
        'Generate a strict JSON object with:',
        '1) title and suggested_course_code (short uppercase code like BIO-101 or CSC-201).',
        '2) markdown_guide: clean, well-organized Markdown summary with LaTeX math ($...$ inline and $$...$$ block) for equations/formulas.',
        '3) flashcards: BETWEEN 15 AND 25 active-recall flashcards (array length 15..25). Every card must have { id, front, back, source_reference, source_page, difficulty_tag }.',
        '4) quiz: EXACTLY 10 multiple-choice questions (array length 10). Every question must have { question, options (4 strings), correct_index (0..3), explanation, source_reference, source_page }.',
        'GROUNDING MANDATE: Every fact, formula, flashcard, and quiz item must be grounded strictly in the provided lecture text. Never invent facts not in the text. Always cite the exact [Slide/Page N] in source_reference and source_page.',
        'difficulty_tag must strictly be "foundational", "conceptual", or "application".',
        mode === 'stem_reasoning'
          ? 'Include step-by-step STEM derivations in markdown_guide using LaTeX math and include application-level problem cards.'
          : 'Keep prompts crisp, high-yield, and exam-focused.',
      ].join(' ');

      const userPrompt = [
        titleHint ? `Title hint: ${titleHint}` : '',
        courseCode ? `Course code hint: ${courseCode}` : '',
        'Uploaded Lecture Content:',
        combinedText.slice(0, 52000),
      ]
        .filter(Boolean)
        .join('\n\n');

      const thinkingLevel = mode === 'stem_reasoning' ? ThinkingLevel.HIGH : ThinkingLevel.LOW;

      const firstResponse = await generateContentWithRetry(ai, {
        model: 'gemini-3.5-flash-lite',
        contents: userPrompt,
        config: {
          systemInstruction,
          responseMimeType: 'application/json',
          responseSchema: STUDY_KIT_RESPONSE_SCHEMA,
          thinkingConfig: { thinkingLevel },
        },
      });

      const rawText = (firstResponse.text ?? '{}').trim();
      let candidateJson: any = null;
      try {
        candidateJson = JSON.parse(rawText);
      } catch {
        candidateJson = null;
      }

      const sanitizedCandidate = {
        title: titleHint?.trim() || candidateJson?.title || candidateJson?.kit_title || 'Lecture Study Kit',
        suggested_course_code: courseCode?.trim() || candidateJson?.suggested_course_code || candidateJson?.course_code || 'GENERAL-101',
        markdown_guide: candidateJson?.markdown_guide || candidateJson?.notes || '## Study Notes\n\nNo guide provided.',
        flashcards: Array.isArray(candidateJson?.flashcards) ? candidateJson.flashcards : [],
        quiz: Array.isArray(candidateJson?.quiz) ? candidateJson.quiz : [],
      };

      let validated = GeneratedStudyKitSchema.safeParse(sanitizedCandidate);

      // Single-retry Zod repair if counts or fields deviate
      if (!validated.success) {
        const repairPrompt = [
          'Repair the following JSON so it strictly satisfies all schema constraints:',
          '- flashcards MUST contain between 15 and 25 items (add grounded cards or trim to fit 15..25).',
          '- quiz MUST contain exactly 10 items, each with 4 options.',
          `Zod validation errors:\n${JSON.stringify(validated.error.issues)}`,
          `Source text summary:\n${combinedText.slice(0, 18000)}`,
          `Original JSON:\n${rawText.slice(0, 24000)}`,
        ].join('\n\n');

        const retryResponse = await generateContentWithRetry(ai, {
          model: 'gemini-3.5-flash-lite',
          contents: repairPrompt,
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema: STUDY_KIT_RESPONSE_SCHEMA,
            thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          },
        });

        try {
          const repairedJson = JSON.parse((retryResponse.text ?? '{}').trim());
          const sanitizedRepaired = {
            title: titleHint?.trim() || repairedJson?.title || repairedJson?.kit_title || 'Lecture Study Kit',
            suggested_course_code: courseCode?.trim() || repairedJson?.suggested_course_code || repairedJson?.course_code || 'GENERAL-101',
            markdown_guide: repairedJson?.markdown_guide || repairedJson?.notes || '## Study Notes\n\nNo guide provided.',
            flashcards: Array.isArray(repairedJson?.flashcards) ? repairedJson.flashcards : [],
            quiz: Array.isArray(repairedJson?.quiz) ? repairedJson.quiz : [],
          };
          validated = GeneratedStudyKitSchema.safeParse(sanitizedRepaired);
        } catch {
          validated = GeneratedStudyKitSchema.safeParse(null);
        }
      }

      if (!validated.success) {
        return res.status(502).json({
          error: 'AI response failed strict schema validation after retry.',
          details: validated.error.flatten(),
        });
      }

      const finalKit = {
        title: titleHint?.trim() || validated.data?.title || 'Lecture Study Kit',
        suggested_course_code: courseCode?.trim() || validated.data?.suggested_course_code || 'GENERAL-101',
        markdown_guide: validated.data?.markdown_guide || '## Study Notes\n\nNo guide provided.',
        flashcards: Array.isArray(validated.data?.flashcards) ? validated.data.flashcards : [],
        quiz: Array.isArray(validated.data?.quiz) ? validated.data.quiz : [],
      };

      studyKitCache.set(contentHash, finalKit);
      return res.json({ studyKit: finalKit, cached: false, contentHash });
    } catch (err) {
      console.error('Error in /api/ai/generate-study-kit:', err);
      const formatted = formatAiHttpError(err, 'Failed to generate study kit.');
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/ai/transcribe-audio', async (req, res) => {
    try {
      const parsed = TranscribeRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid audio payload.' });
      }
      const { base64Audio, mimeType } = parsed.data;
      const ai = getAiClient();
      const response = await generateContentWithRetry(ai, {
        model: 'gemini-3.5-flash-lite',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: base64Audio,
              },
            },
            {
              text: 'Transcribe this lecture audio accurately into clean, structured study notes with topic headings.',
            },
          ],
        },
      });
      const transcript = (response.text ?? '').trim();
      if (!transcript) {
        return res.status(422).json({ error: 'No speech could be transcribed from the audio.' });
      }
      const integrity = checkExamIntegrity(transcript);
      if (!integrity.allowed) {
        return res.status(422).json({ error: integrity.reason, academicIntegrityBlocked: true });
      }
      return res.json({ transcript });
    } catch (err) {
      console.error('Error in /api/ai/transcribe-audio:', err);
      const formatted = formatAiHttpError(err, 'Audio transcription failed.');
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/ai/quality-check', async (req, res) => {
    try {
      const parsed = QualityCheckRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Answer text must be at least 5 characters.' });
      }
      const { questionTitle, questionBody, answerBody } = parsed.data;
      const ai = getAiClient();

      const prompt = [
        `Question Title: ${questionTitle}`,
        `Question Body: ${questionBody}`,
        `Student Answer: ${answerBody}`,
        'Score this peer answer strictly from 1 to 10 on three criteria: clarityScore, accuracyScore, and relevanceScore.',
        'Flag low-effort spam, gibberish, or one-line guesses with low scores (< 6) and constructive feedback explaining what reasoning or proof is missing.',
      ].join('\n\n');

      const response = await generateContentWithRetry(ai, {
        model: 'gemini-3.5-flash-lite',
        contents: prompt,
        config: {
          systemInstruction:
            'You are StudyPal Academic Peer-Review Moderator (UC15/UC16). Return strict JSON scoring clarityScore (1-10), accuracyScore (1-10), relevanceScore (1-10), isRelevant, isSubstantive, and constructive feedback.',
          responseMimeType: 'application/json',
          responseSchema: RUBRIC_RESPONSE_SCHEMA,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      const raw = JSON.parse((response.text ?? '{}').trim()) as Record<string, unknown>;
      const clamp10 = (v: unknown) => Math.max(1, Math.min(10, Math.round(Number(v) || 1)));
      const clarityScore = clamp10(raw.clarityScore);
      const accuracyScore = clamp10(raw.accuracyScore);
      const relevanceScore = clamp10(raw.relevanceScore);
      const aiQualityScore = clamp10((clarityScore + accuracyScore + relevanceScore) / 3);
      const isRelevant = Boolean(raw.isRelevant);
      const isSubstantive = Boolean(raw.isSubstantive);
      const passed = aiQualityScore >= 6 && isRelevant && isSubstantive;

      const candidate = {
        clarityScore,
        accuracyScore,
        relevanceScore,
        aiQualityScore,
        isRelevant,
        isSubstantive,
        passed,
        feedback:
          typeof raw.feedback === 'string' && raw.feedback.trim().length >= 5
            ? raw.feedback.trim().slice(0, 450)
            : passed
            ? 'Clear, accurate, and relevant conceptual explanation.'
            : 'Please expand your reasoning with concrete steps or definitions directly addressing the question.',
      };

      const validated = AnswerRubricSchema.safeParse(candidate);
      if (!validated.success) {
        return res.status(502).json({ error: 'Rubric evaluation returned unexpected format.' });
      }
      return res.json({ rubric: validated.data });
    } catch (err) {
      console.error('Error in /api/ai/quality-check:', err);
      const formatted = formatAiHttpError(err, 'Quality check failed.');
      return res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post('/api/bounties/trigger-payout-webhook', async (req, res) => {
    try {
      const parsed = PayoutWebhookRequestSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid payout webhook payload.', details: parsed.error.flatten() });
      }

      const data = parsed.data;
      if (data.payerId === data.winnerId) {
        return res.status(403).json({ error: 'Anti-collusion check: payerId cannot equal winnerId.' });
      }

      const webhookPayload = {
        event: 'bounty.payout.released',
        txRef: data.txRef,
        questionId: data.questionId,
        provider: data.provider,
        railType:
          data.provider === 'reloadly'
            ? 'airtime_data_regional_voucher'
            : 'global_digital_gift_card',
        amountCents: data.amountCents,
        platformFeeCents: data.platformFeeCents,
        currency: data.currency,
        payerId: data.payerId,
        winner: {
          uid: data.winnerId,
          displayName: data.winnerName,
          contact: data.recipientContact?.trim() || 'winner-account-email-on-file',
        },
        dispatchedAt: new Date().toISOString(),
      };

      const configuredWebhookUrl = process.env.FIREBASE_PAYOUT_WEBHOOK_URL?.trim();
      if (configuredWebhookUrl) {
        const bodyStr = JSON.stringify(webhookPayload);
        const headers: Record<string, string> = {
          'Content-Type': 'application/json',
        };
        const secret = process.env.PAYOUT_WEBHOOK_SECRET?.trim();
        if (secret) {
          const sig = crypto.createHmac('sha256', secret).update(bodyStr).digest('hex');
          headers['X-StudyPal-Signature'] = `sha256=${sig}`;
        }
        const upstream = await withTimeout(
          fetch(configuredWebhookUrl, {
            method: 'POST',
            headers,
            body: bodyStr,
          }),
          10000
        );
        const responseText = await upstream.text();
        if (!upstream.ok) {
          return res.status(502).json({
            error: `Cloud Function webhook returned HTTP ${upstream.status}: ${responseText.slice(0, 200)}`,
          });
        }
        return res.json({
          dispatched: true,
          mode: 'live_webhook',
          endpoint: configuredWebhookUrl,
          statusCode: upstream.status,
          webhookPayload,
        });
      }

      return res.json({
        dispatched: true,
        mode: 'simulation',
        endpoint: 'https://us-central1-studypal-cloud.cloudfunctions.net/releaseBountyPayout',
        statusCode: 202,
        webhookPayload,
        message:
          data.provider === 'reloadly'
            ? 'Cloud Function webhook payload validated & queued for Reloadly airtime/data/voucher fulfillment (sandbox simulation).'
            : 'Cloud Function webhook payload validated & queued for Tremendous digital gift card fulfillment (sandbox simulation).',
      });
    } catch (err) {
      console.error('Error in /api/bounties/trigger-payout-webhook:', err);
      return res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to trigger payout webhook.',
      });
    }
  });

  app.get('/api/security/firestore-rules', async (_req, res) => {
    try {
      const rulesPath = path.resolve(__dirname, 'firestore.rules');
      const content = await fs.readFile(rulesPath, 'utf8');
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="firestore.rules"');
      return res.send(content);
    } catch {
      return res.status(404).json({ error: 'firestore.rules file not found in project root.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StudyPal server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
