/**
 * Translates technical, Firestore, network, AI, or file-parsing errors
 * into short, warm, everyday student-friendly messages.
 * Never returns raw JSON blobs, stack traces, or developer jargon.
 */
export function toFriendlyError(
  err: unknown,
  fallback = 'Something went wrong—please try again in a moment.'
): string {
  const rawMessage =
    typeof err === 'string'
      ? err
      : err instanceof Error
      ? err.message
      : '';

  const trimmed = rawMessage.trim();
  if (!trimmed) return fallback;

  // Unwrap structured JSON error blobs (e.g. FirestoreErrorInfo) without ever exposing them
  let coreMessage = trimmed;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed) as { error?: unknown; message?: unknown };
      if (typeof parsed?.error === 'string') {
        coreMessage = parsed.error;
      } else if (typeof parsed?.message === 'string') {
        coreMessage = parsed.message;
      } else {
        return fallback;
      }
    } catch {
      return fallback;
    }
  }

  const lower = coreMessage.toLowerCase();

  if (
    lower.includes('missing or insufficient permissions') ||
    lower.includes('permission-denied') ||
    lower.includes('permission denied')
  ) {
    return "Couldn't complete that right now—please sign in with Google and try again.";
  }

  if (
    lower.includes('auth/popup-closed-by-user') ||
    lower.includes('auth/cancelled-popup-request') ||
    lower.includes('cancelled')
  ) {
    return 'Sign-in was cancelled. Tap Sign In with Google whenever you are ready.';
  }

  if (lower.includes('auth/popup-blocked')) {
    return 'Your browser blocked the sign-in window. Please allow pop-ups and try again.';
  }

  if (lower.includes('auth/web-storage-unsupported') || lower.includes('web-storage-unsupported')) {
    return 'Sign-in needs browser storage enabled for pop-ups. Try opening StudyPal in a full browser tab.';
  }

  if (
    lower.includes('pending promise was never set') ||
    lower.includes('internal assertion failed')
  ) {
    return 'Sign-in could not finish—please allow pop-ups for this site and try again.';
  }

  if (lower.includes('auth/unauthorized-domain')) {
    return 'Google sign-in is not available on this web address right now.';
  }

  if (
    lower.includes('failed to fetch') ||
    lower.includes('network') ||
    lower.includes('offline') ||
    lower.includes('err_internet') ||
    lower.includes('load failed')
  ) {
    return 'Could not connect right now—check your internet connection and try again.';
  }

  if (
    lower.includes('quota') ||
    lower.includes('429') ||
    lower.includes('rate limit') ||
    lower.includes('resource_exhausted')
  ) {
    return 'Too many requests right now—please wait a moment and try again.';
  }

  if (
    lower.includes('api key') ||
    lower.includes('api_key') ||
    lower.includes('missing_api_key') ||
    lower.includes('proxy_generation_disabled') ||
    lower.includes('unauthorized') ||
    lower.includes('401') ||
    lower.includes('403')
  ) {
    return 'Please check your AI key in Settings (⚙️), or keep studying with Built-in Study Mode.';
  }

  if (
    lower.includes('invalid json') ||
    lower.includes('not valid json') ||
    lower.includes('json') ||
    lower.includes('parse') ||
    lower.includes('corrupt')
  ) {
    return "This file couldn't be read—try another PDF, Word doc, photo, or StudyPal Backup File.";
  }

  if (lower.includes('anti-collusion') || lower.includes('own answer')) {
    return 'You cannot select your own answer for a question you posted.';
  }

  if (lower.includes('not-found') || lower.includes('not found')) {
    return 'We could not find that item—it may have been removed.';
  }

  // Guard against leaking remaining technical jargon or raw error codes
  if (
    /\{|\}|exception|stack|firestore|indexeddb|fsrs|schema|payload|regex|http\s*\d{3}|status\s*\d{3}/i.test(
      coreMessage
    )
  ) {
    return fallback;
  }

  return coreMessage.length > 180 ? `${coreMessage.slice(0, 177)}...` : coreMessage;
}
