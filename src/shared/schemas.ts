import { z } from 'zod';

export type StudyMode = 'balanced' | 'math_science';

export const DifficultyTagSchema = z.enum(['foundational', 'conceptual', 'application']);

export const AcademicIntegrityResultSchema = z.object({
  is_violation: z.boolean(),
  violation_type: z.enum(['none', 'live_exam', 'cheating_request']),
  reason: z.string().min(3).max(500),
});

export type AcademicIntegrityResultDTO = z.infer<typeof AcademicIntegrityResultSchema>;

export const StudyCardSchema = z.object({
  id: z.string().min(1).max(64),
  front: z.string().min(3).max(600),
  back: z.string().min(3).max(1600),
  source_reference: z.string().min(2).max(180),
  source_page: z.number().int().min(1).max(2000),
  difficulty_tag: DifficultyTagSchema,
});

export const QuizQuestionSchema = z.object({
  question: z.string().min(5).max(600),
  options: z.array(z.string().min(1).max(260)).length(4),
  correct_index: z.number().int().min(0).max(3),
  explanation: z.string().min(5).max(800),
  source_reference: z.string().min(2).max(180),
  source_page: z.number().int().min(1).max(2000),
});

export const GeneratedStudyKitSchema = z.object({
  title: z.string().min(2).max(140),
  suggested_course_code: z.string().min(2).max(24),
  markdown_guide: z.string().min(40).max(30000),
  flashcards: z.array(StudyCardSchema).min(15).max(25),
  quiz: z.array(QuizQuestionSchema).length(10),
});

export type StudyCardDTO = z.infer<typeof StudyCardSchema>;
export type QuizQuestionDTO = z.infer<typeof QuizQuestionSchema>;
export type GeneratedStudyKitDTO = z.infer<typeof GeneratedStudyKitSchema>;

export const AnswerRubricSchema = z.object({
  clarityScore: z.number().int().min(1).max(10),
  accuracyScore: z.number().int().min(1).max(10),
  relevanceScore: z.number().int().min(1).max(10),
  aiQualityScore: z.number().int().min(1).max(10),
  isRelevant: z.boolean(),
  isSubstantive: z.boolean(),
  passed: z.boolean(),
  feedback: z.string().min(5).max(450),
});

export type AnswerRubricDTO = z.infer<typeof AnswerRubricSchema>;

export const EXAM_INTEGRITY_PATTERNS: RegExp[] = [
  /do\s+not\s+distribute/i,
  /proctored\s+exam(?:ination)?/i,
  /active\s+exam\s+paper/i,
  /confidential\s+final\s+exam/i,
  /live\s+assessment\s+watermark/i,
  /unauthorized\s+reproduction\s+prohibited/i,
  /give\s+me\s+(?:the\s+)?answers\s+to\s+(?:this|my)\s+(?:test|exam|quiz)/i,
  /solve\s+(?:this|my)\s+(?:graded|live|online)\s+(?:test|exam|quiz)/i,
];

export function checkExamIntegrity(text: string): { allowed: boolean; reason?: string } {
  for (const pattern of EXAM_INTEGRITY_PATTERNS) {
    if (pattern.test(text)) {
      return {
        allowed: false,
        reason:
          'Academic Integrity Warning: this input appears to contain live graded examination material or a direct test-answering request. StudyPal only generates study guides, flashcards, and practice quizzes from lecture notes, slides, and permitted study materials.',
      };
    }
  }
  return { allowed: true };
}
