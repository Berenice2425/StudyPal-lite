import type {
  GeneratedStudyKitDTO,
  StudyCardDTO,
  QuizQuestionDTO,
  StudyMode,
} from '../shared/schemas';

const TOPIC_STOPWORDS = new Set(('the a an and or of to in on for with by from as at is are was were be been being this that these those it its into than then which who whom whose what when where why how can will would should could may might also such other more most some any each many much very their there they them we our you your he she his her not only both either neither between during over under about after before while because process energy').split(' '));
const PRONOUN_START = /^(it|this|these|those|they|there|we|you|he|she|in|on|at|for|when|while|if|as)\b/i;
const titleCase = (t: string) => t.replace(/\b([a-z])/g, (m) => m.toUpperCase());

/** "Photosynthesis is the process..." -> "Photosynthesis"; "The Calvin cycle occurs..." -> "Calvin Cycle". */
function subjectOfSentence(sentence: string): string | null {
  const clean = sentence.replace(/^#+\s*/, '').replace(/\*\*/g, '').trim();
  const m = clean.match(/^(.{3,60}?)\s+(is|are|was|were|refers to|means|describes|involves|occurs|takes place|consists of|can be defined as)\b/i);
  if (!m) return null;
  const subject = m[1].replace(/^(the|a|an)\s+/i, '').replace(/[,:;]+$/, '').trim();
  const words = subject.split(/\s+/);
  if (PRONOUN_START.test(subject) || words.length > 6 || subject.length < 3) return null;
  return titleCase(subject);
}

/** Most repeated meaningful word (5+ letters) in the text, as a fallback topic. */
function dominantTerm(text: string): string | null {
  const counts = new Map<string, number>();
  for (const w of text.toLowerCase().match(/[a-z][a-z-]{4,}/g) || []) {
    if (TOPIC_STOPWORDS.has(w)) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  const best = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 2 ? titleCase(best[0]) : null;
}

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
  formulaExpr?: string;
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
        // Plain prose: "Photosynthesis is the process by which..." names its subject before the verb.
        // Use that, or the most repeated key term, rather than the first five words of a sentence.
        topic = subjectOfSentence(firstCandidate) || dominantTerm(rawLines.join(' ') || text) || topic;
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

const MATH_SYMBOL_RE = /[=≈≠≤≥∝→⇌∑∫√Δ∂λθωπ±×÷]/;
const EXPONENT_OR_SUBSCRIPT_RE =
  /[A-Za-z0-9)]\s*\^\s*\{?-?[A-Za-z0-9]+\}?|\b[A-Za-z]{1,2}_\{?[A-Za-z0-9]+\}?/;
const CHEMICAL_FORMULA_RE =
  /\b(?:H2O|CO2|O2|N2|H2|CH4|NH3|H2SO4|HCl|NaOH|NaCl|C6H12O6|CaCO3|NO2|SO2|ATP|ADP|NADH|NAD\+|FADH2|[A-Z][a-z]?\d+(?:[A-Z][a-z]?\d*)+)\b/;
const SCIENTIFIC_UNIT_RE =
  /\b(?:m\/s(?:\^2|²)?|km\/h|kg\s*[·*]\s*m\/s(?:\^2|²)?|kJ\/mol|J\/mol|mol\/L|N\/m(?:\^2|²)?|W\/m(?:\^2|²)?|Hz|kHz|MHz|kPa|MPa|atm|eV|MeV|Ω|mol)\b/;
const FORMULA_KEYWORD_RE =
  /\b(?:equation|formula|law|theorem|principle|identity|constant|rate\s+law|equilibrium|reaction|stoichiometry|derivative|integral|momentum|kinetic\s+energy|potential\s+energy|ohm'?s\s+law|newton'?s|ideal\s+gas|boyle'?s|charles'?s|pythagorean|quadratic|enthalpy|entropy|gibbs)\b/i;

function hasMathOrFormulaSignal(line: string): boolean {
  if (!line || line.length < 6) return false;
  if (MATH_SYMBOL_RE.test(line)) return true;
  if (EXPONENT_OR_SUBSCRIPT_RE.test(line)) return true;
  if (CHEMICAL_FORMULA_RE.test(line)) return true;
  if (SCIENTIFIC_UNIT_RE.test(line)) return true;
  return FORMULA_KEYWORD_RE.test(line) && /\d|[A-Z]\s*=|\bwhere\b/i.test(line);
}

/**
 * Formats bare formulas, chemical compounds, arrows, and powers into clean KaTeX-ready LaTeX
 * while preserving any existing $...$ math delimiters.
 */
function toLatexExpression(expr: string): string {
  let out = expr.trim();
  // Strip outer $ if already wrapped
  if (out.startsWith('$$') && out.endsWith('$$')) {
    out = out.slice(2, -2).trim();
  } else if (out.startsWith('$') && out.endsWith('$')) {
    out = out.slice(1, -1).trim();
  }

  out = out
    .replace(/→/g, '\\rightarrow ')
    .replace(/->/g, '\\rightarrow ')
    .replace(/⇌/g, '\\rightleftharpoons ')
    .replace(/≈/g, '\\approx ')
    .replace(/≠/g, '\\neq ')
    .replace(/≤/g, '\\leq ')
    .replace(/≥/g, '\\geq ')
    .replace(/∝/g, '\\propto ')
    .replace(/∑/g, '\\sum ')
    .replace(/∫/g, '\\int ')
    .replace(/√\(([^)]+)\)/g, '\\sqrt{$1}')
    .replace(/√([A-Za-z0-9]+)/g, '\\sqrt{$1}')
    .replace(/Δ/g, '\\Delta ')
    .replace(/∂/g, '\\partial ')
    .replace(/λ/g, '\\lambda ')
    .replace(/θ/g, '\\theta ')
    .replace(/ω/g, '\\omega ')
    .replace(/π/g, '\\pi ')
    .replace(/±/g, '\\pm ')
    .replace(/×/g, '\\times ')
    .replace(/÷/g, '\\div ')
    .replace(/·/g, '\\cdot ')
    .replace(/\b1\/2\b/g, '\\frac{1}{2}')
    .replace(/\^(\-?[A-Za-z0-9]+)/g, '^{$1}')
    // Format chemical digits like H2O -> H_2O inside math expression
    .replace(/\b([A-Z][a-z]?)(\d+)/g, '$1_{$2}')
    .replace(/\s+/g, ' ')
    .trim();

  return out;
}

function formatInlineMathInSentence(text: string): string {
  if (/\$[^$]+\$/.test(text)) return text;

  // Format standalone chemical tokens and exponent tokens cleanly for KaTeX
  return text
    .replace(
      /\b(H2O|CO2|O2|N2|H2|CH4|NH3|H2SO4|HCl|NaOH|NaCl|C6H12O6|CaCO3|NO2|SO2|FADH2)\b/g,
      (chem) => `$${chem.replace(/(\d+)/g, '_$1')}$`
    )
    .replace(
      /\b([A-Za-z0-9]+\^(?:\{[^}]+\}|-?[A-Za-z0-9]+))\b/g,
      (pow) => `$${pow.replace(/\^(-?[A-Za-z0-9]+)/, '^{$1}')}$`
    );
}

/**
 * Extracts explicit equations, laws, theorems, chemical reactions, and variable definitions
 * from lecture segments so Math & Science Formulas mode produces high-yield formula cards.
 */
function extractFormulaConceptsFromSegments(segments: CleanedSegment[]): ExtractedConcept[] {
  const concepts: ExtractedConcept[] = [];
  const seenKeys = new Set<string>();

  const pushFormula = (concept: ExtractedConcept) => {
    const cleanTerm = cleanPhrase(concept.term);
    const cleanAnswer = concept.answer.trim();
    if (!cleanTerm || cleanTerm.length < 3 || cleanAnswer.length < 10) return;
    const key = `${cleanTerm.toLowerCase()}::${(concept.formulaExpr || cleanAnswer).toLowerCase().slice(0, 60)}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    concepts.push({
      ...concept,
      term: cleanTerm,
      answer: cleanAnswer,
      category: 'formula',
    });
  };

  for (const seg of segments) {
    const candidateLines = seg.bullets.flatMap((b) =>
      b.split(/(?<=[.!?])\s+(?=[A-Z0-9])/).map((s) => s.trim())
    );

    for (const line of candidateLines) {
      if (line.length < 8 || BOILERPLATE_SENTENCE_RE.test(line)) continue;
      if (!hasMathOrFormulaSignal(line)) continue;

      // Pattern 1: "Named Law / Formula: equation (where ...)"
      const namedColonMatch = line.match(
        /^([A-Za-z0-9''\s()-]{3,52})\s*:\s*(.{3,220})$/
      );
      if (namedColonMatch && MATH_SYMBOL_RE.test(namedColonMatch[2])) {
        const conceptName = cleanPhrase(namedColonMatch[1]);
        const rhsBody = namedColonMatch[2].trim();
        // Split equation part from "where ..." / "with ..." explanation if present
        const whereSplit = rhsBody.match(/^(.{3,95}?)(?:\s*[,;(]\s*(?:where|with|in\s+units|measured\s+in)\b(.+))?$/i);
        const rawEq = (whereSplit?.[1] || rhsBody).replace(/[.;,]+$/, '').trim();
        const varNote = whereSplit?.[2] ? `Where ${cleanPhrase(whereSplit[2])}.` : '';
        const latexEq = toLatexExpression(rawEq);

        pushFormula({
          term: conceptName,
          formulaExpr: `$${latexEq}$`,
          question: `Formula / Law for ${conceptName}`,
          answer: varNote ? `$$${latexEq}$$\n${varNote}` : `$$${latexEq}$$ — ${formatInlineMathInSentence(rhsBody)}`,
          pageNumber: seg.pageNumber,
          topic: seg.topic,
          category: 'formula',
        });
        continue;
      }

      // Pattern 2: "Concept (equation)" e.g. "Ideal Gas Law (PV = nRT)" or "Ohm's Law (V = IR)"
      const parenFormulaMatch = line.match(
        /\b([A-Za-z][A-Za-z0-9''\s-]{3,42}?)\s*\(([^()]{3,75}[=≈→⇌][^()]{1,75})\)/
      );
      if (parenFormulaMatch) {
        const conceptName = cleanPhrase(parenFormulaMatch[1]);
        const rawEq = parenFormulaMatch[2].trim();
        const latexEq = toLatexExpression(rawEq);
        pushFormula({
          term: conceptName,
          formulaExpr: `$${latexEq}$`,
          question: `Formula / Law for ${conceptName}`,
          answer: `$$${latexEq}$$\n${formatInlineMathInSentence(line)}`,
          pageNumber: seg.pageNumber,
          topic: seg.topic,
          category: 'formula',
        });
        continue;
      }

      // Pattern 3: Chemical or mathematical equation anywhere in sentence: "LHS = RHS" or "A + B -> C"
      const eqInlineMatch = line.match(
        /^(.*?\b(?:for|is\s+given\s+by|defined\s+as|states\s+that|expressed\s+as|formula\s+is)\s+)?([A-Za-z0-9Δ∑∫√_()^{}\s+\-*/·×]{1,42}\s*(?:=|≈|∝|→|->|⇌)\s*[A-Za-z0-9Δ∑∫√_()^{}\s+\-*/·×.,]{1,80})(.*)$/i
      );
      if (eqInlineMatch && eqInlineMatch[2].trim().length >= 5) {
        const prefixText = cleanPhrase(eqInlineMatch[1] || '');
        const rawEq = eqInlineMatch[2].replace(/[.,;]+$/, '').trim();
        const suffixText = cleanPhrase(eqInlineMatch[3] || '');
        const latexEq = toLatexExpression(rawEq);

        // Derive meaningful concept name from prefix or LHS
        const lhsLabel = cleanPhrase(rawEq.split(/=|≈|∝|→|->|⇌/)[0] || '');
        let conceptName = seg.topic;
        if (prefixText.length >= 4 && prefixText.length <= 48) {
          conceptName = prefixText
            .replace(/\b(?:is\s+given\s+by|defined\s+as|states\s+that|expressed\s+as|formula\s+is|for)\b/gi, '')
            .trim();
        } else if (lhsLabel.length >= 2 && lhsLabel.length <= 32 && !/^\d+$/.test(lhsLabel)) {
          conceptName = `${lhsLabel} (${seg.topic})`;
        }
        if (!conceptName || conceptName.length < 3) conceptName = seg.topic;

        const details = suffixText
          ? formatInlineMathInSentence(suffixText)
          : formatInlineMathInSentence(line);

        pushFormula({
          term: conceptName,
          formulaExpr: `$${latexEq}$`,
          question: `Formula / Law for ${conceptName}`,
          answer: `$$${latexEq}$$\n${details}`,
          pageNumber: seg.pageNumber,
          topic: seg.topic,
          category: 'formula',
        });
        continue;
      }

      // Pattern 4: Named Law / Theorem / Principle / Unit rule without explicit '='
      const lawMatch = line.match(
        /^(?:The\s+)?([A-Za-z0-9''\s-]{3,48}?(?:Law|Theorem|Principle|Equation|Formula|Constant|Rule|Effect|Cycle|Unit))\b[:\s]+(.{14,260})$/i
      );
      if (lawMatch) {
        const lawName = cleanPhrase(lawMatch[1]);
        const formattedBody = formatInlineMathInSentence(line);
        pushFormula({
          term: lawName,
          question: `Formula / Law for ${lawName}`,
          answer: formattedBody,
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
  studyMode: StudyMode = 'balanced'
): GeneratedStudyKitDTO {
  const isMathScience = studyMode === 'math_science';
  const segments = buildCleanedSegments(chunks);
  const formulaConcepts = extractFormulaConceptsFromSegments(segments);
  const generalConcepts = extractConceptsFromSegments(segments);
  const concepts = isMathScience
    ? [...formulaConcepts, ...generalConcepts]
    : [...generalConcepts, ...formulaConcepts];

  // 1. Resolve Clean Title & Course Code
  let resolvedTitle = titleHint?.trim();
  if (!resolvedTitle) {
    const meaningfulTopic = segments.find(
      (s) => s.topic && !/^Section\s+\d+$/i.test(s.topic) && !isNoiseHeaderToken(s.topic)
    )?.topic;
    resolvedTitle = meaningfulTopic || (courseCode ? `${courseCode.toUpperCase()} Study Kit` : 'Lecture Study Kit');
  }
  if (isMathScience && !/formula|equation|stem|math|science/i.test(resolvedTitle)) {
    resolvedTitle = `${resolvedTitle} — Formulas & Equations`;
  }
  const resolvedCourse = (courseCode?.trim() || 'GEN-101').toUpperCase();

  // 2. Build 15 to 25 Clean Question -> Answer Flashcards
  const flashcards: StudyCardDTO[] = [];
  const usedQuestions = new Set<string>();
  const usedAnswers = new Set<string>();

  // Priority A: In Math & Science mode, formulaConcepts come first as Formula Flashcards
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
      back: isMathScience ? formatInlineMathInSentence(c.answer) : c.answer,
      source_reference: `${c.topic} (p. ${c.pageNumber})`,
      source_page: c.pageNumber,
      difficulty_tag:
        c.category === 'formula'
          ? 'application'
          : isMathScience
          ? 'conceptual'
          : i % 2 === 0
          ? 'foundational'
          : 'application',
    });
  }

  // Priority B: Substantive sentences (in Math & Science mode, prioritize sentences containing formulas/units/chemicals)
  const rawSubstantive: { sentence: string; pageNumber: number; topic: string; hasMath: boolean }[] = [];
  for (const seg of segments) {
    const sents = seg.text
      .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
      .map((s) => cleanPhrase(s))
      .filter((s) => s.length >= 24 && s.length <= 280 && !BOILERPLATE_SENTENCE_RE.test(s));
    for (const s of sents) {
      const normalized = /[.!?]$/.test(s) ? s : `${s}.`;
      rawSubstantive.push({
        sentence: isMathScience ? formatInlineMathInSentence(normalized) : normalized,
        pageNumber: seg.pageNumber,
        topic: seg.topic,
        hasMath: hasMathOrFormulaSignal(s),
      });
    }
  }

  const substantiveSentences = isMathScience
    ? [
        ...rawSubstantive.filter((s) => s.hasMath),
        ...rawSubstantive.filter((s) => !s.hasMath),
      ]
    : rawSubstantive;

  for (let i = 0; i < substantiveSentences.length && flashcards.length < 20; i++) {
    const item = substantiveSentences[i];
    const aKey = item.sentence.toLowerCase().slice(0, 80);
    if (usedAnswers.has(aKey)) continue;

    let question = '';
    if (isMathScience && item.hasMath) {
      question = `Formula / Principle in ${item.topic}: what relationship or rule applies?`;
    } else {
      question = buildQuestionFromSentence(item.sentence, item.topic).question;
    }

    const qKey = question.toLowerCase();
    if (usedQuestions.has(qKey)) {
      question = `${question.replace(/[?:]+$/, '')} (Part ${flashcards.length + 1})?`;
    }

    usedQuestions.add(question.toLowerCase());
    usedAnswers.add(aKey);
    flashcards.push({
      id: `fc-${flashcards.length + 1}`,
      front: question,
      back: item.sentence,
      source_reference: `${item.topic} (p. ${item.pageNumber})`,
      source_page: item.pageNumber,
      difficulty_tag: item.hasMath ? 'application' : flashcards.length % 3 === 0 ? 'foundational' : 'conceptual',
    });
  }

  // Priority C: If material is short, pad cleanly to 15 cards from cleaned bullets/sections
  let segCursor = 0;
  while (flashcards.length < 15) {
    const seg = segments[segCursor % Math.max(1, segments.length)];
    segCursor++;
    if (!seg) {
      flashcards.push({
        id: `fc-${flashcards.length + 1}`,
        front: isMathScience
          ? `Which key equation or unit rule should you verify in ${resolvedTitle}?`
          : `What core concept should you review in ${resolvedTitle}?`,
        back: isMathScience
          ? `Review the core equations, variable definitions, and units summarized in ${resolvedTitle}.`
          : `Review the primary definitions and examples outlined in ${resolvedTitle}.`,
        source_reference: resolvedTitle,
        source_page: 1,
        difficulty_tag: 'foundational',
      });
      continue;
    }

    const bullet =
      seg.bullets.find((b) => !usedAnswers.has(b.toLowerCase().slice(0, 80)) && b.length >= 16) ||
      cleanPhrase(seg.text.slice(0, 240));

    const formattedBullet = isMathScience ? formatInlineMathInSentence(bullet) : bullet;
    const cleanAnswer = /[.!?]$/.test(formattedBullet) ? formattedBullet : `${formattedBullet}.`;
    const front = isMathScience
      ? `Formula / Key Law from "${seg.topic}" (Focus ${flashcards.length + 1}):`
      : `Explain a core takeaway from "${seg.topic}" (Focus ${flashcards.length + 1}):`;

    usedAnswers.add(cleanAnswer.toLowerCase().slice(0, 80));
    flashcards.push({
      id: `fc-${flashcards.length + 1}`,
      front,
      back: cleanAnswer || `Key foundational concept discussed under ${seg.topic}.`,
      source_reference: `${seg.topic} (p. ${seg.pageNumber})`,
      source_page: seg.pageNumber,
      difficulty_tag: isMathScience ? 'application' : 'foundational',
    });
  }

  // 3. Build Exactly 10 Practice Quiz Questions
  const quiz: QuizQuestionDTO[] = [];
  const answerPool = [
    ...concepts.map((c) => c.formulaExpr || c.answer),
    ...substantiveSentences.map((s) => s.sentence),
    ...flashcards.map((f) => f.back),
  ]
    .map((a) => a.replace(/\n+/g, ' ').trim())
    .filter((a, idx, arr) => a.length >= 10 && arr.indexOf(a) === idx);

  const genericDistractors = isMathScience
    ? [
        'It reverses the proportionality between the dependent and independent variables.',
        'It assumes constant zero acceleration and neglects all system energy terms.',
        'It applies only when units are dimensionless and temperature equals 0 K.',
        'It equates the product of constants to the inverse square of time.',
      ]
    : [
        'It only applies when initial system conditions remain completely static.',
        'It bypasses standard execution order and operates independently of inputs.',
        'It serves solely as an optional formatting convention rather than a functional rule.',
        'It reverses the primary relationship established in the core framework.',
      ];

  for (let qIdx = 0; qIdx < 10; qIdx++) {
    let questionStem = '';
    let correctAnswer = '';
    let explanationText = '';
    let sourcePage = 1;
    let sourceTopic = resolvedTitle;

    if (qIdx < concepts.length) {
      const c = concepts[qIdx];
      if (isMathScience && c.category === 'formula' && c.formulaExpr) {
        questionStem = `Which equation or relationship correctly represents ${c.term}?`;
        correctAnswer = c.formulaExpr;
        explanationText = `Grounded in ${c.topic}: ${c.answer.replace(/\n+/g, ' ')}`;
      } else if (isMathScience && c.category === 'formula') {
        questionStem = `According to ${c.term}, which statement or quantitative relationship is accurate?`;
        correctAnswer = c.answer.replace(/\n+/g, ' ');
        explanationText = `Grounded in ${c.topic}: ${correctAnswer}`;
      } else {
        questionStem = `Which statement accurately describes "${c.term}"?`;
        correctAnswer = c.answer.replace(/\n+/g, ' ');
        explanationText = `Correct answer grounded in ${c.topic}: ${correctAnswer}`;
      }
      sourcePage = c.pageNumber;
      sourceTopic = c.topic;
    } else if (qIdx < flashcards.length) {
      const card = flashcards[qIdx];
      questionStem = card.front.endsWith(':')
        ? `${card.front.slice(0, -1)}?`
        : card.front;
      correctAnswer = card.back.replace(/\n+/g, ' ');
      explanationText = `Grounded in ${card.source_reference}: ${correctAnswer}`;
      sourcePage = card.source_page;
      sourceTopic = card.source_reference;
    } else {
      const seg = segments[qIdx % Math.max(1, segments.length)];
      questionStem = isMathScience
        ? `Which scientific principle or relationship applies in "${seg?.topic || resolvedTitle}"?`
        : `Which takeaway best summarizes "${seg?.topic || resolvedTitle}"?`;
      correctAnswer = formatInlineMathInSentence(
        seg?.bullets[0] || `Core concept covered in ${resolvedTitle}.`
      );
      explanationText = `Grounded in ${seg?.topic || resolvedTitle}: ${correctAnswer}`;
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
      explanation: explanationText,
      source_reference: `${sourceTopic} (p. ${sourcePage})`,
      source_page: sourcePage,
    });
  }

  // 4. Build Well-Organized Markdown Study Guide
  const distinctTopics = Array.from(
    new Set(segments.map((s) => s.topic).filter((t) => !/^Section\s+\d+$/i.test(t)))
  ).slice(0, 6);

  let markdown = `# ${resolvedTitle}\n\n`;
  markdown += `**Course:** \`${resolvedCourse}\` · **Mode:** ${
    isMathScience ? 'Math & Science Formulas' : 'Balanced Study Kit'
  } · **Sections Analyzed:** ${Math.max(1, segments.length)}\n\n`;

  markdown += `## Executive Overview\n\n`;
  if (isMathScience) {
    markdown += `This formula-focused study guide extracts equations, laws, theorems, units, and scientific relationships from **${resolvedTitle}**${
      distinctTopics.length > 0 ? ` across ${distinctTopics.map((t) => `**${t}**`).join(', ')}` : ''
    }.\n\n`;
  } else if (distinctTopics.length > 0) {
    markdown += `This structured study guide organizes core concepts from **${resolvedTitle}**, covering ${distinctTopics
      .map((t) => `**${t}**`)
      .join(', ')}. Use the definitions, section takeaways, active-recall flashcards, and practice quiz to test mastery.\n\n`;
  } else {
    markdown += `This structured study guide synthesizes the key definitions, main takeaways, active-recall flashcards, and practice quiz questions extracted from your lecture material.\n\n`;
  }

  if (isMathScience && formulaConcepts.length > 0) {
    markdown += `## Core Equations, Laws & Formulas\n\n`;
    for (const fc of formulaConcepts.slice(0, 14)) {
      markdown += `### ${fc.term} *(${fc.topic}, p. ${fc.pageNumber})*\n\n`;
      markdown += `${fc.answer}\n\n`;
    }
  }

  if (generalConcepts.length > 0) {
    markdown += isMathScience
      ? `## Key Theorems, Units & Definitions\n\n`
      : `## Key Definitions & Core Concepts\n\n`;
    for (const c of generalConcepts.slice(0, 14)) {
      const formattedAns = isMathScience ? formatInlineMathInSentence(c.answer) : c.answer;
      markdown += `- **${c.term}** *(${c.topic}, p. ${c.pageNumber})*: ${formattedAns}\n`;
    }
    markdown += `\n`;
  }

  markdown += isMathScience
    ? `## Derivations & Section Breakdown\n\n`
    : `## Organized Section Takeaways\n\n`;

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
      const enriched = isMathScience ? formatInlineMathInSentence(pt) : pt;
      const formatted = /[.!?]$/.test(enriched) ? enriched : `${enriched}.`;
      markdown += `- ${formatted}\n`;
    }
    markdown += `\n`;
  }

  markdown += isMathScience
    ? `## Formula Mastery Checklist\n\n`
    : `## High-Yield Exam Review Checklist\n\n`;
  markdown += `- [ ] Practice all ${flashcards.length} active-recall flashcards using Smart Daily Review.\n`;
  markdown += `- [ ] Complete the ${quiz.length}-question practice quiz and verify units and derivations.\n`;
  markdown += `- [ ] Review core equations, laws, and definitions above prior to your exam date.\n`;

  return {
    title: resolvedTitle,
    suggested_course_code: resolvedCourse,
    markdown_guide: markdown,
    flashcards,
    quiz,
  };
}
