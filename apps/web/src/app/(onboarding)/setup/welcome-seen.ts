'use client';

const WELCOME_SEEN_STORAGE_KEY = 'roomote-setup-welcome-seen';

export function markSetupWelcomeSeen(): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.sessionStorage.setItem(WELCOME_SEEN_STORAGE_KEY, 'true');
  } catch {
    // Ignore sessionStorage failures.
  }
}

export function hasSeenSetupWelcome(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }

  try {
    return window.sessionStorage.getItem(WELCOME_SEEN_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}
