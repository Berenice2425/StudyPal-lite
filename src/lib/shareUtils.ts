export type ShareMethod = 'files' | 'webshare' | 'clipboard' | 'aborted';

export interface ShareStudyPalResult {
  method: ShareMethod;
  url: string;
}

export async function shareStudyPal(customUrl?: string): Promise<ShareStudyPalResult> {
  const shareUrl =
    customUrl ||
    (typeof window !== 'undefined' && window.location.origin) ||
    'https://studypal-lite.pages.dev/';
  const shareTitle = 'StudyPal — Smart AI Study Companion & Flashcards';
  const shareBody =
    'Turn your notes into smart flashcards, quizzes, and study guides in seconds. Try StudyPal for free:';
  const shareText = `${shareTitle}\n${shareBody}`;

  // 1. Try sharing with the StudyPal badge image attached (include URL in text so WhatsApp preserves the link)
  try {
    const response = await fetch('/logo.png');
    if (response.ok) {
      const blob = await response.blob();
      const file = new File([blob], 'studypal-badge.png', { type: 'image/png' });

      if (
        typeof navigator !== 'undefined' &&
        navigator.canShare &&
        navigator.canShare({ files: [file] })
      ) {
        await navigator.share({
          title: shareTitle,
          text: `${shareText}\n${shareUrl}`,
          files: [file],
        });
        return { method: 'files', url: shareUrl };
      }
    }
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      return { method: 'aborted', url: shareUrl };
    }
  }

  // 2. Fallback: Standard Web Share API (triggers WhatsApp rich link preview card)
  if (typeof navigator !== 'undefined' && navigator.share) {
    try {
      await navigator.share({
        title: shareTitle,
        text: shareText,
        url: shareUrl,
      });
      return { method: 'webshare', url: shareUrl };
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        return { method: 'aborted', url: shareUrl };
      }
    }
  }

  // 3. Fallback: Copy clean message + link to clipboard
  const clipboardText = `${shareText} ${shareUrl}`;
  let copied = false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(clipboardText);
      copied = true;
    } catch {
      copied = false;
    }
  }

  if (!copied && typeof document !== 'undefined') {
    try {
      const helper = document.createElement('textarea');
      helper.value = clipboardText;
      helper.setAttribute('readonly', '');
      helper.style.position = 'fixed';
      helper.style.opacity = '0';
      document.body.appendChild(helper);
      helper.select();
      document.execCommand('copy');
      document.body.removeChild(helper);
    } catch {
      // Ignore if clipboard is blocked
    }
  }

  return { method: 'clipboard', url: shareUrl };
}
