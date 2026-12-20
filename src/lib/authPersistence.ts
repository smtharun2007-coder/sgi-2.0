import type { SupportedStorage } from "@supabase/supabase-js";

const AUTH_PERSIST_PREF_KEY = "sgi-auth-persist";

function hasStoredSupabaseLocalToken(): boolean {
  if (typeof window === "undefined") return false;
  try {
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && /^sb-.*-auth-token$/.test(k)) {
        return true;
      }
    }
  } catch {
    // Ignore storage access errors
  }
  return false;
}

export function getAuthPersistencePreference(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const raw = window.localStorage.getItem(AUTH_PERSIST_PREF_KEY);
    if (raw === "local") return true;
    if (raw === "session") return false;
    return hasStoredSupabaseLocalToken();
  } catch {
    return false;
  }
}

export function setAuthPersistencePreference(keepSignedIn: boolean): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      AUTH_PERSIST_PREF_KEY,
      keepSignedIn ? "local" : "session"
    );
  } catch {
    // Ignore storage access errors
  }
}

/**
 * Stores Supabase Auth tokens in `localStorage` when "Keep me signed in" is enabled,
 * and in `sessionStorage` otherwise so closing the browser/PWA clears non-persisted sessions.
 */
export function createAdaptiveSupabaseStorage(): SupportedStorage {
  return {
    getItem(key: string): string | null {
      if (typeof window === "undefined") return null;
      try {
        const pref = window.localStorage.getItem(AUTH_PERSIST_PREF_KEY);
        if (pref === "session") {
          return window.sessionStorage.getItem(key);
        }
        if (pref === "local") {
          return window.localStorage.getItem(key) ?? window.sessionStorage.getItem(key);
        }
        return window.sessionStorage.getItem(key) ?? window.localStorage.getItem(key);
      } catch {
        return null;
      }
    },
    setItem(key: string, value: string): void {
      if (typeof window === "undefined") return;
      const keepSignedIn = getAuthPersistencePreference();
      try {
        if (keepSignedIn) {
          window.localStorage.setItem(key, value);
          try {
            window.sessionStorage.removeItem(key);
          } catch {
            // ignore
          }
        } else {
          window.sessionStorage.setItem(key, value);
          try {
            window.localStorage.removeItem(key);
          } catch {
            // ignore
          }
        }
      } catch {
        // Ignore storage quota / privacy mode errors
      }
    },
    removeItem(key: string): void {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.removeItem(key);
      } catch {
        // ignore
      }
      try {
        window.sessionStorage.removeItem(key);
      } catch {
        // ignore
      }
    },
  };
}
