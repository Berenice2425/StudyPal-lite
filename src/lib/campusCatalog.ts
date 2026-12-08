export const NIGERIAN_UNIVERSITIES: readonly string[] = [
  'UNILAG',
  'OAU',
  'UI',
  'UNN',
  'ABU',
  'UNILORIN',
  'UNIBEN',
  'FUTA',
  'FUTO',
  'LASU',
  'COVENANT',
  'BABCOCK',
  'UNIPORT',
  'BUK',
  'NOUN',
  'Other / General',
];

export const COMMON_COURSES: readonly string[] = [
  'GNS 101',
  'GNS 102',
  'GST 111',
  'MTH 101',
  'CHM 101',
  'PHY 101',
  'BIO 101',
  'CSC 101',
  'ECN 101',
  'ACC 101',
];

export const LEVEL_FILTER_OPTIONS: readonly string[] = [
  '100L',
  '200L',
  '300L',
  '400L',
  '500L',
];

export const PUBLISH_LEVEL_OPTIONS: readonly string[] = [
  '100 Level',
  '200 Level',
  '300 Level',
  '400 Level',
  '500 Level',
];

export const SEMESTER_OPTIONS: readonly string[] = [
  'First Semester',
  'Second Semester',
];

export function normalizeCourseCodeKey(code: string): string {
  return code.trim().toUpperCase().replace(/[\s_-]+/g, ' ');
}

export function normalizeLevelKey(level?: string): string {
  if (!level) return '';
  const match = level.match(/(100|200|300|400|500)/);
  return match ? `${match[1]}L` : level.trim().toUpperCase();
}

export function normalizeSemesterValue(semester?: string): string {
  if (!semester) return '';
  const lower = semester.trim().toLowerCase();
  if (lower.includes('first') || lower === '1st semester' || lower === '1st') {
    return 'First Semester';
  }
  if (lower.includes('second') || lower === '2nd semester' || lower === '2nd') {
    return 'Second Semester';
  }
  return semester.trim();
}
