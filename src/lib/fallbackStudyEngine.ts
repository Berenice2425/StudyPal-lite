import type {
  GeneratedStudyKitDTO,
  StudyCardDTO,
  QuizQuestionDTO,
} from '../shared/schemas';

interface CleanedSegment {
  pageNumber: number;
  topic: string;
  text: string;
  bullets: string[];
}

interface ExtractedConcept {
  term: string;
  question: string;
  answer: string;
  pageNumber: number;
  topic: string;
  category: 'definition' | 'formula' | 'process' | 'concept';
}

const COURSE_CODE_OR_LECTURE_ID_RE =
  /\b[A-Z]{2,6}[-_\s]?\d{2,4}(?:[-_][A-Z0-9]+)+\b|\b[A-Z]{2,5}[-_\s]?\d{3,4}[A-Z]?\b/g;

const BOILERPLATE_SENTENCE_RE =
  /^(?:welcome\s+to|today\s+we\s+(?:will|are\s+going)|in\s+this\s+(?:lecture|session|module)|learning\s+objectives?|agenda|outline|table\s+of\s+contents|references?|bibliography|thank\s+you|questions\??|copyright|all\s+rights\s+reserved|instructor\s*:|professor\s*:|dr\.?\s+[A-Z]|slide\s+\d+|page\s+\d+)/i;

function isNoiseHeaderToken(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  if (/^\[?(?:page|slide)\s*\d+(?:\s*(?:of|\/)\s*\d+)?\]?$/i.test(t)) return true;
  if (/^(?:week|lecture|module|chapter|unit|session|part)\s*\d+$/i.test(t)) return true;
  if (/^(?:fall|spring|summer|winter)\s+20\d{2}$/i.test(t)) return true;
  if (/^\d{1,4}$/.test(t)) return true;
  if (/^[A-Z]{2,6}[-_\s]?\d{2,4}(?:[-_][A-Z0-9]+)*$/i.test(t)) return true;
  return false;
}

/**
 * Removes [Page N], slide headers, course codes, and formatting artifacts from raw text.
 */
function stripHeaderClutter(raw: string): string {
  let cleaned = raw
    // Remove explicit [Page X] or [Slide X] tags
    .replace(/\[(?:Slide\/)?(?:Page|Slide)\s*\d+\]/gi, ' ')
    // Remove "Page 3 of 24" or "Slide 3 / 24"
    .replace(/\b(?:Page|Slide)\s+\d+(?:\s*(?:of|\/)\s*\d+)?\b/gi, ' ')
    // Remove course + lecture codes like CSC102-S010-L1, CS-101, BIO 101-L02
    .replace(COURSE_CODE_OR_LECTURE_ID_RE, ' ')
    // Remove copyright notices
    .replace(/©\s*\d{4}[^\n.]*/gi, ' ')
    // Normalize bullet glyphs into newlines so items separate cleanly
    .replace(/\s*[•▪◦➢➔►]\s*/g, '\n')
    // Collapse excess horizontal whitespace
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Strip leading punctuation/separators left over after removing codes
  cleaned = cleaned.replace(/^[\s\-–—:|/•]+/, '').trim();
  return cleaned;
}

/**
 * Unpacks chunked PDF/text blocks into clean per-page segments and removes
 * headers/footers that repeat identically across multiple pages.
 */
function buildCleanedSegments(chunks: { pageNumber: number; text: string }[]): CleanedSegment[] {
  const rawPages: { pageNumber: number; text: string }[] = [];

  for (const chunk of chunks) {
    const raw = chunk.text || '';
    const pageTagRegex = /\[Page\s+(\d+)\]/gi;
    const matches = Array.from(raw.matchAll(pageTagRegex));

    if (matches.length > 0) {
      for (let i = 0; i < matches.length; i++) {
        const match = matches[i];
        const pageNum = parseInt(match[1], 10) || chunk.pageNumber || 1;
        const start = (match.index ?? 0) + match[0].length;
        const end = i + 1 < matches.length ? (matches[i + 1].index ?? raw.length) : raw.length;
        const body = raw.slice(start, end).trim();
        if (body.length > 0) {
          rawPages.push({ pageNumber: pageNum, text: body });
        }
      }
    } else if (raw.trim().length > 0) {
      rawPages.push({ pageNumber: chunk.pageNumber || 1, text: raw.trim() });
    }
  }

  // First-pass header cleanup
  const preCleaned = rawPages.map((p) => ({
    pageNumber: p.pageNumber,
    text: stripHeaderClutter(p.text),
  }));

  // Detect repeating leading phrases (common slide deck title/footer across >=2 pages)
  const prefixCounts = new Map<string, number>();
  for (const p of preCleaned) {
    const words = p.text.split(/\s+/).filter(Boolean);
    if (words.length >= 4) {
      for (const len of [2, 3, 4, 5]) {
        const prefix = words.slice(0, len).join(' ');
        if (prefix.length >= 8 && prefix.length <= 65) {
          prefixCounts.set(prefix, (prefixCounts.get(prefix) || 0) + 1);
        }
      }
    }
  }

  let repeatingPrefix = '';
  if (preCleaned.length >= 3) {
    for (const [prefix, count] of prefixCounts.entries()) {
      if (count >= Math.max(2, Math.floor(preCleaned.length * 0.4)) && prefix.length > repeatingPrefix.length) {
        repeatingPrefix = prefix;
      }
    }
  }

  const segments: CleanedSegment[] = [];
  for (const p of preCleaned) {
    let text = p.text;
    if (repeatingPrefix && text.startsWith(repeatingPrefix)) {
      text = text.slice(repeatingPrefix.length).replace(/^[\s\-–—:|/]+/, '').trim();
    }

    // Split into clean clauses/bullets
    const rawLines = text
      .split(/\n+/)
      .flatMap((line) => {
        const trimmed = line.trim();
        if (!trimmed) return [];
        if (trimmed.length <= 220) return [trimmed];
        return trimmed.split(/(?<=[.!?])\s+(?=[A-Z0-9])/).map((s) => s.trim());
      })
      .map((l) => l.replace(/^[\-–—*•]+\s*/, '').trim())
      .filter((l) => l.length >= 12 && !isNoiseHeaderToken(l) && !BOILERPLATE_SENTENCE_RE.test(l));

    if (rawLines.length === 0 && text.length < 15) continue;

    // Derive a clean topic heading for this section
    let topic = `Section ${p.pageNumber}`;
    const firstCandidate = rawLines[0] || '';
    if (firstCandidate) {
      const colonIdx = firstCandidate.indexOf(':');
      if (colonIdx > 3 && colonIdx <= 48) {
        topic = firstCandidate.slice(0, colonIdx).replace(/\*\*/g, '').trim();
      } else if (firstCandidate.length <= 58 && !/[.!?]$/.test(firstCandidate)) {
        topic = firstCandidate.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim();
      } else {
        const topicWords = firstCandidate
          .replace(/^#+\s*/, '')
          .replace(/\*\*/g, '')
          .split(/\s+/)
          .slice(0, 5)
          .join(' ')
          .replace(/[,:;.\-]+$/, '');
        if (topicWords.length >= 5) {
          topic = topicWords;
        }
      }
    }

    segments.push({
      pageNumber: p.pageNumber,
      topic,
      text: rawLines.join(' ') || text,
      bullets: rawLines,
    });
  }

  return segments;
}

function cleanPhrase(phrase: string): string {
  return phrase
    .replace(/\*\*/g, '')
    .replace(/^[\s\-–—:,;]+|[\s\-–—:,;]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidConceptTerm(term: string): boolean {
  if (term.length < 3 || term.length > 55) return false;
  if (isNoiseHeaderToken(term)) return false;
  if (/^(?:example|note|summary|overview|conclusion|introduction|fig|figure|table|step\s*\d+|page|slide)/i.test(term)) {
    return false;
  }
  const wordCount = term.split(/\s+/).length;
  return wordCount <= 7;
}

/**
 * Builds natural Question -> Answer concepts from definitions, acronyms, formulas, and key principles.
 */
function extractConceptsFromSegments(segments: CleanedSegment[]): ExtractedConcept[] {
  const concepts: ExtractedConcept[] = [];
  const seenTerms = new Set<string>();
  const seenAnswers = new Set<string>();

  const pushConcept = (concept: ExtractedConcept) => {
    const cleanTerm = cleanPhrase(concept.term);
    const cleanAnswer = cleanPhrase(concept.answer);
    if (!isValidConceptTerm(cleanTerm) || cleanAnswer.length < 18) return;
    if (BOILERPLATE_SENTENCE_RE.test(cleanAnswer)) return;

    const termKey = cleanTerm.toLowerCase();
    const ansKey = cleanAnswer.toLowerCase().slice(0, 80);
    if (seenTerms.has(termKey) || seenAnswers.has(ansKey)) return;

    seenTerms.add(termKey);
    seenAnswers.add(ansKey);

    concepts.push({
      ...concept,
      term: cleanTerm,
      answer: /[.!?]$/.test(cleanAnswer) ? cleanAnswer : `${cleanAnswer}.`,
    });
  };

  for (const seg of segments) {
    const text = seg.text;

    // 1. Bold definitions: **Term**: explanation
    for (const match of text.matchAll(/\*\*([^*:\n]{3,48})\*\*\s*[:\-–—]\s*([^.\n]{18,280}\.?)/g)) {
      pushConcept({
        term: match[1],
        question: `What is ${cleanPhrase(match[1])}?`,
        answer: match[2],
        pageNumber: seg.pageNumber,
        topic: seg.topic,
        category: 'definition',
      });
    }

    // 2. Sentence-level patterns across bullets and sentences
    const candidateLines = seg.bullets.flatMap((b) =>
      b.split(/(?<=[.!?])\s+(?=[A-Z0-9])/).map((s) => s.trim())
    );

    for (const line of candidateLines) {
      if (line.length < 22 || BOILERPLATE_SENTENCE_RE.test(line)) continue;

      // Pattern A: "Term: definition"
      const colonMatch = line.match(/^([A-Za-z0-9][A-Za-z0-9\s()\/_-]{2,45})\s*:\s*(.{18,280})$/);
      if (colonMatch) {
        const term = cleanPhrase(colonMatch[1]);
        pushConcept({
          term,
          question: `What is ${term}, and how is it described in ${seg.topic}?`,
          answer: colonMatch[2],
          pageNumber: seg.pageNumber,
          topic: seg.topic,
          category: 'definition',
        });
        continue;
      }

      // Pattern B: "X is defined as Y" / "X refers to Y" / "X is a Y"
      const defVerbMatch = line.match(
        /^(?:An?\s+|The\s+)?([A-Za-z][A-Za-z0-9\s-]{2,42}?)\s+(?:is defined as|refers to|means|represents|is the process of|is a type of|is an?)\s+(.{16,260})$/i
      );
      if (defVerbMatch) {
        const term = cleanPhrase(defVerbMatch[1]);
        pushConcept({
          term,
          question: `What is ${term}?`,
          answer: line,
          pageNumber: seg.pageNumber,
          topic: seg.topic,
          category: 'definition',
        });
        continue;
      }

      // Pattern C: "X allows / enables / performs / determines / consists of Y"
      const funcMatch = line.match(
        /^(?:An?\s+|The\s+)?([A-Za-z][A-Za-z0-9\s-]{2,40}?)\s+(?:allows|enables|performs|determines|controls|stores|executes|converts|consists of|contains|uses)\s+(.{15,250})$/i
      );
      if (funcMatch) {
        const term = cleanPhrase(funcMatch[1]);
        pushConcept({
          term,
          question: `What is the role or function of ${term}?`,
          answer: line,
          pageNumber: seg.pageNumber,
          topic: seg.topic,
          category: 'process',
        });
        continue;
      }

      // Pattern D: Acronyms "ABC (Full Expansion)"
      const acronymMatch = line.match(/\b([A-Z]{2,7})\s*\(([A-Z][A-Za-z\s-]{5,55})\)/);
      if (acronymMatch) {
        const abbr = acronymMatch[1];
        const expanded = acronymMatch[2];
        pushConcept({
          term: abbr,
          question: `What does ${abbr} stand for, and how is it used?`,
          answer: `${abbr} stands for ${expanded}. ${line}`,
          pageNumber: seg.pageNumber,
          topic: seg.topic,
          category: 'definition',
        });
        continue;
      }

      // Pattern E: Formulas / Equations
      const formulaMatch = line.match(/^([A-Za-z][A-Za-z0-9\s_-]{2,32})\s*=\s*(.{4,90})$/);
      if (formulaMatch) {
        const name = cleanPhrase(formulaMatch[1]);
        pushConcept({
          term: `${name} Formula`,
          question: `What is the formula or relationship for ${name}?`,
          answer: line,
          pageNumber: seg.pageNumber,
          topic: seg.topic,
          category: 'formula',
        });
      }
    }
  }

  return concepts;
}

/**
 * Extracts clean, substantive sentences and synthesizes a natural question stem for each.
 */
function buildQuestionFromSentence(sentence: string, topic: string): { question: string; topicLabel: string } {
  // Remove leading transition words for cleaner topic extraction
  const stripped = sentence
    .replace(
      /^(?:However|Therefore|Thus|Furthermore|Moreover|Additionally|In addition|For example|Specifically|Notice that|Note that|In contrast|Unlike [^,]+),?\s+/i,
      ''
    )
    .trim();

  // Check if it has a contrast ("whereas", "unlike", "compared to")
  if (/\b(?:whereas|unlike|compared\s+to|in\s+contrast\s+to)\b/i.test(sentence)) {
    const words = stripped.split(/\s+/).slice(0, 4).join(' ').replace(/[,:;]+$/, '');
    return {
      question: `What key distinction is made regarding ${words}?`,
      topicLabel: words,
    };
  }

  // Extract first noun-like subject before common verbs
  const verbSplit = stripped.match(
    /^(?:An?\s+|The\s+)?([A-Za-z0-9][A-Za-z0-9\s-]{3,42}?)\s+(?:is|are|was|were|can|will|must|helps|provides|creates|uses|requires|occurs|happens)\b/i
  );
  if (verbSplit) {
    const subject = cleanPhrase(verbSplit[1]);
    if (subject.length >= 3 && !isNoiseHeaderToken(subject)) {
      return {
        question: `Explain the key principle of ${subject} mentioned in ${topic}:`,
        topicLabel: subject,
      };
    }
  }

  const fallbackWords = stripped.split(/\s+/).slice(0, 5).join(' ').replace(/[,:;.!?]+$/, '');
  return {
    question: `What key concept does "${topic}" establish about ${fallbackWords}?`,
    topicLabel: fallbackWords,
  };
}

/**
 * Instant local study kit generator that produces clean Question -> Answer flashcards (15-25),
 * 10 grounded quiz questions, and an organized Markdown study guide without raw page headers.
 */
export function generateFallbackStudyKit(
  chunks: { pageNumber: number; text: string }[],
  titleHint?: string,
  courseCode?: string,
  mode: 'standard' | 'stem_reasoning' = 'standard'
): GeneratedStudyKitDTO {
  const segments = buildCleanedSegments(chunks);
  const concepts = extractConceptsFromSegments(segments);

  // 1. Resolve Clean Title & Course Code
  let resolvedTitle = titleHint?.trim();
  if (!resolvedTitle) {
    const meaningfulTopic = segments.find(
      (s) => s.topic && !/^Section\s+\d+$/i.test(s.topic) && !isNoiseHeaderToken(s.topic)
    )?.topic;
    resolvedTitle = meaningfulTopic || (courseCode ? `${courseCode.toUpperCase()} Study Kit` : 'Lecture Study Kit');
  }
  const resolvedCourse = (courseCode?.trim() || 'GEN-101').toUpperCase();

  // 2. Build 15 to 25 Clean Question -> Answer Flashcards
  const flashcards: StudyCardDTO[] = [];
  const usedQuestions = new Set<string>();
  const usedAnswers = new Set<string>();

  // Priority A: Extracted definitions, acronyms, processes, and formulas
  for (let i = 0; i < concepts.length && flashcards.length < 25; i++) {
    const c = concepts[i];
    const qKey = c.question.toLowerCase();
    const aKey = c.answer.toLowerCase().slice(0, 80);
    if (usedQuestions.has(qKey) || usedAnswers.has(aKey)) continue;

    usedQuestions.add(qKey);
    usedAnswers.add(aKey);
    flashcards.push({
      id: `fc-${flashcards.length + 1}`,
      front: c.question,
      back: c.answer,
      source_reference: `${c.topic} (p. ${c.pageNumber})`,
      source_page: c.pageNumber,
      difficulty_tag:
        c.category === 'formula' || mode === 'stem_reasoning'
          ? 'conceptual'
          : i % 2 === 0
          ? 'foundational'
          : 'application',
    });
  }

  // Priority B: Substantive sentences converted into clean Question -> Answer cards
  const substantiveSentences: { sentence: string; pageNumber: number; topic: string }[] = [];
  for (const seg of segments) {
    const sents = seg.text
      .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
      .map((s) => cleanPhrase(s))
      .filter((s) => s.length >= 32 && s.length <= 260 && !BOILERPLATE_SENTENCE_RE.test(s));
    for (const s of sents) {
      substantiveSentences.push({
        sentence: /[.!?]$/.test(s) ? s : `${s}.`,
        pageNumber: seg.pageNumber,
        topic: seg.topic,
      });
    }
  }

  for (let i = 0; i < substantiveSentences.length && flashcards.length < 20; i++) {
    const item = substantiveSentences[i];
    const aKey = item.sentence.toLowerCase().slice(0, 80);
    if (usedAnswers.has(aKey)) continue;

    const { question } = buildQuestionFromSentence(item.sentence, item.topic);
    const qKey = question.toLowerCase();
    if (usedQuestions.has(qKey)) continue;

    usedQuestions.add(qKey);
    usedAnswers.add(aKey);
    flashcards.push({
      id: `fc-${flashcards.length + 1}`,
      front: question,
      back: item.sentence,
      source_reference: `${item.topic} (p. ${item.pageNumber})`,
      source_page: item.pageNumber,
      difficulty_tag: flashcards.length % 3 === 0 ? 'foundational' : 'application',
    });
  }

  // Priority C: If material is short, pad cleanly to 15 cards from cleaned bullets/sections (never raw [Page X] headers)
  let segCursor = 0;
  while (flashcards.length < 15) {
    const seg = segments[segCursor % Math.max(1, segments.length)];
    segCursor++;
    if (!seg) {
      flashcards.push({
        id: `fc-${flashcards.length + 1}`,
        front: `What core concept should you review in ${resolvedTitle}?`,
        back: `Review the primary definitions and examples outlined in ${resolvedTitle}.`,
        source_reference: resolvedTitle,
        source_page: 1,
        difficulty_tag: 'foundational',
      });
      continue;
    }

    const bullet =
      seg.bullets.find((b) => !usedAnswers.has(b.toLowerCase().slice(0, 80)) && b.length >= 20) ||
      cleanPhrase(seg.text.slice(0, 240));

    const cleanAnswer = /[.!?]$/.test(bullet) ? bullet : `${bullet}.`;
    const front = `Explain a core takeaway from "${seg.topic}" (Focus ${flashcards.length + 1}):`;

    usedAnswers.add(cleanAnswer.toLowerCase().slice(0, 80));
    flashcards.push({
      id: `fc-${flashcards.length + 1}`,
      front,
      back: cleanAnswer || `Key foundational concept discussed under ${seg.topic}.`,
      source_reference: `${seg.topic} (p. ${seg.pageNumber})`,
      source_page: seg.pageNumber,
      difficulty_tag: 'foundational',
    });
  }

  // 3. Build Exactly 10 Practice Quiz Questions
  const quiz: QuizQuestionDTO[] = [];
  const answerPool = [
    ...concepts.map((c) => c.answer),
    ...substantiveSentences.map((s) => s.sentence),
    ...flashcards.map((f) => f.back),
  ].filter((a, idx, arr) => a.length >= 18 && arr.indexOf(a) === idx);

  const genericDistractors = [
    'It only applies when initial system conditions remain completely static.',
    'It bypasses standard execution order and operates independently of inputs.',
    'It serves solely as an optional formatting convention rather than a functional rule.',
    'It reverses the primary relationship established in the core framework.',
  ];

  for (let qIdx = 0; qIdx < 10; qIdx++) {
    let questionStem = '';
    let correctAnswer = '';
    let sourcePage = 1;
    let sourceTopic = resolvedTitle;

    if (qIdx < concepts.length) {
      const c = concepts[qIdx];
      questionStem = `Which statement accurately describes "${c.term}"?`;
      correctAnswer = c.answer;
      sourcePage = c.pageNumber;
      sourceTopic = c.topic;
    } else if (qIdx < flashcards.length) {
      const card = flashcards[qIdx];
      questionStem = card.front.endsWith(':')
        ? `${card.front.slice(0, -1)}?`
        : card.front;
      correctAnswer = card.back;
      sourcePage = card.source_page;
      sourceTopic = card.source_reference;
    } else {
      const seg = segments[qIdx % Math.max(1, segments.length)];
      questionStem = `Which takeaway best summarizes "${seg?.topic || resolvedTitle}"?`;
      correctAnswer = seg?.bullets[0] || `Core concept covered in ${resolvedTitle}.`;
      sourcePage = seg?.pageNumber || 1;
      sourceTopic = seg?.topic || resolvedTitle;
    }

    const distractors = answerPool
      .filter((d) => d !== correctAnswer && d.toLowerCase() !== correctAnswer.toLowerCase())
      .slice(qIdx * 2, qIdx * 2 + 3);

    let fallbackIdx = 0;
    while (distractors.length < 3) {
      const candidate = genericDistractors[fallbackIdx % genericDistractors.length];
      fallbackIdx++;
      if (!distractors.includes(candidate) && candidate !== correctAnswer) {
        distractors.push(candidate);
      }
    }

    const correctIndex = qIdx % 4;
    const options = [...distractors.slice(0, 3)];
    options.splice(correctIndex, 0, correctAnswer);

    quiz.push({
      question: questionStem,
      options,
      correct_index: correctIndex,
      explanation: `Correct answer grounded in ${sourceTopic}: ${correctAnswer}`,
      source_reference: `${sourceTopic} (p. ${sourcePage})`,
      source_page: sourcePage,
    });
  }

  // 4. Build Well-Organized Markdown Study Guide
  const distinctTopics = Array.from(
    new Set(segments.map((s) => s.topic).filter((t) => !/^Section\s+\d+$/i.test(t)))
  ).slice(0, 6);

  let markdown = `# ${resolvedTitle}\n\n`;
  markdown += `**Course:** \`${resolvedCourse}\` · **Sections Analyzed:** ${Math.max(1, segments.length)}\n\n`;

  markdown += `## Executive Overview\n\n`;
  if (distinctTopics.length > 0) {
    markdown += `This structured study guide organizes core concepts from **${resolvedTitle}**, covering ${distinctTopics
      .map((t) => `**${t}**`)
      .join(', ')}. Use the definitions, section takeaways, active-recall flashcards, and practice quiz to test mastery.\n\n`;
  } else {
    markdown += `This structured study guide synthesizes the key definitions, main takeaways, active-recall flashcards, and practice quiz questions extracted from your lecture material.\n\n`;
  }

  if (concepts.length > 0) {
    markdown += `## Key Definitions & Core Concepts\n\n`;
    for (const c of concepts.slice(0, 14)) {
      markdown += `- **${c.term}** *(${c.topic}, p. ${c.pageNumber})*: ${c.answer}\n`;
    }
    markdown += `\n`;
  }

  markdown += `## Organized Section Takeaways\n\n`;
  // Group segments with the same topic heading so notes read cohesively
  const groupedSections: { topic: string; pages: number[]; points: string[] }[] = [];
  for (const seg of segments) {
    const existing = groupedSections.find(
      (g) => g.topic.toLowerCase() === seg.topic.toLowerCase()
    );
    const cleanPoints = seg.bullets
      .filter((b) => b.toLowerCase() !== seg.topic.toLowerCase() && b.length >= 16)
      .slice(0, 6);

    if (existing) {
      if (!existing.pages.includes(seg.pageNumber)) existing.pages.push(seg.pageNumber);
      for (const pt of cleanPoints) {
        if (!existing.points.includes(pt)) existing.points.push(pt);
      }
    } else if (cleanPoints.length > 0 || seg.text.length >= 20) {
      groupedSections.push({
        topic: seg.topic,
        pages: [seg.pageNumber],
        points: cleanPoints.length > 0 ? cleanPoints : [cleanPhrase(seg.text.slice(0, 260))],
      });
    }
  }

  for (const sec of groupedSections.slice(0, 12)) {
    const pageLabel =
      sec.pages.length === 1 ? `p. ${sec.pages[0]}` : `pp. ${sec.pages[0]}–${sec.pages[sec.pages.length - 1]}`;
    markdown += `### ${sec.topic} *(${pageLabel})*\n\n`;
    for (const pt of sec.points.slice(0, 6)) {
      const formatted = /[.!?]$/.test(pt) ? pt : `${pt}.`;
      markdown += `- ${formatted}\n`;
    }
    markdown += `\n`;
  }

  markdown += `## High-Yield Exam Review Checklist\n\n`;
  markdown += `- [ ] Practice all ${flashcards.length} Question → Answer flashcards using Spaced Repetition.\n`;
  markdown += `- [ ] Complete the ${quiz.length}-question practice quiz and verify any missed concepts.\n`;
  markdown += `- [ ] Review key definitions and formulas above prior to your exam date.\n`;

  return {
    title: resolvedTitle,
    suggested_course_code: resolvedCourse,
    markdown_guide: markdown,
    flashcards,
    quiz,
  };
}
