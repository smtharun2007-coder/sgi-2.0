import * as React from "react";
import { ShieldCheck } from "lucide-react";

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: HTMLElement,
        options: {
          sitekey: string;
          theme?: "light" | "dark" | "auto";
          callback?: (token: string) => void;
          "expired-callback"?: () => void;
          "error-callback"?: () => void;
        }
      ) => string;
      reset: (widgetId: string) => void;
      remove: (widgetId: string) => void;
    };
  }
}

const TURNSTILE_SCRIPT_ID = "sgi-cf-turnstile-script";
const TURNSTILE_SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

export interface LoginChallengeState {
  challengeRequired: boolean;
  turnstileToken: string;
  turnstileResetNonce: number;
}

export type LoginChallengeAction =
  | { type: "ROLE_CHANGED" }
  | { type: "IDENTIFIER_CHANGED" }
  | { type: "TOKEN_UPDATED"; token: string }
  | { type: "TOKEN_EXPIRED" }
  | { type: "LOGIN_SUCCEEDED" }
  | { type: "LOGIN_FAILED"; serverRequestedChallenge: boolean; hadSubmittedToken: boolean };

export const INITIAL_LOGIN_CHALLENGE_STATE: LoginChallengeState = {
  challengeRequired: false,
  turnstileToken: "",
  turnstileResetNonce: 0,
};

/**
 * Pure Turnstile challenge lifecycle reducer used by LoginPage so spent,
 * expired, or context-invalidated tokens are always cleared and re-issued.
 */
export function reduceLoginChallengeState(
  state: LoginChallengeState,
  action: LoginChallengeAction
): LoginChallengeState {
  switch (action.type) {
    case "ROLE_CHANGED":
    case "IDENTIFIER_CHANGED":
      if (!state.challengeRequired && !state.turnstileToken) return state;
      return {
        challengeRequired: false,
        turnstileToken: "",
        turnstileResetNonce: state.turnstileResetNonce + 1,
      };
    case "TOKEN_UPDATED":
      return {
        ...state,
        turnstileToken: action.token,
      };
    case "TOKEN_EXPIRED":
      return {
        ...state,
        turnstileToken: "",
      };
    case "LOGIN_SUCCEEDED":
      return {
        challengeRequired: false,
        turnstileToken: "",
        turnstileResetNonce: state.challengeRequired
          ? state.turnstileResetNonce + 1
          : state.turnstileResetNonce,
      };
    case "LOGIN_FAILED": {
      const nextRequired = state.challengeRequired || action.serverRequestedChallenge;
      const shouldReset =
        action.serverRequestedChallenge ||
        action.hadSubmittedToken ||
        state.challengeRequired;
      return {
        challengeRequired: nextRequired,
        turnstileToken: "",
        turnstileResetNonce: shouldReset
          ? state.turnstileResetNonce + 1
          : state.turnstileResetNonce,
      };
    }
  }
}

export function getTurnstileSiteKey(): string {
  const rawEnv = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};
  return (rawEnv.VITE_TURNSTILE_SITE_KEY ?? "").trim();
}

export interface TurnstileChallengeWidgetProps {
  onTokenChange: (token: string) => void;
  resetNonce?: number;
  siteKeyOverride?: string;
}

/**
 * Renders the public Cloudflare Turnstile verification challenge when triggered
 * by `auth-login` (`403 CHALLENGE_REQUIRED`). Uses only `VITE_TURNSTILE_SITE_KEY`.
 */
export function TurnstileChallengeWidget({
  onTokenChange,
  resetNonce = 0,
  siteKeyOverride,
}: TurnstileChallengeWidgetProps) {
  const siteKey = (siteKeyOverride ?? getTurnstileSiteKey()).trim();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const widgetIdRef = React.useRef<string | null>(null);
  const mountGenRef = React.useRef(0);
  const onTokenRef = React.useRef(onTokenChange);
  const [loadError, setLoadError] = React.useState(false);

  onTokenRef.current = onTokenChange;

  React.useEffect(() => {
    if (!siteKey) return;

    const myGen = ++mountGenRef.current;
    let cancelled = false;

    const removeCurrentWidget = () => {
      if (widgetIdRef.current && window.turnstile) {
        try {
          window.turnstile.remove(widgetIdRef.current);
        } catch {
          // ignore cleanup errors
        }
        widgetIdRef.current = null;
      }
    };

    const mountWidget = () => {
      if (
        cancelled ||
        myGen !== mountGenRef.current ||
        !containerRef.current ||
        !window.turnstile
      ) {
        return;
      }
      removeCurrentWidget();
      widgetIdRef.current = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme: "auto",
        callback: (token: string) => {
          if (cancelled || myGen !== mountGenRef.current) return;
          setLoadError(false);
          onTokenRef.current(token);
        },
        "expired-callback": () => {
          if (cancelled || myGen !== mountGenRef.current) return;
          onTokenRef.current("");
        },
        "error-callback": () => {
          if (cancelled || myGen !== mountGenRef.current) return;
          setLoadError(true);
          onTokenRef.current("");
        },
      });
    };

    if (window.turnstile) {
      mountWidget();
    } else {
      let script = document.getElementById(TURNSTILE_SCRIPT_ID) as HTMLScriptElement | null;
      const handleLoad = () => mountWidget();
      const handleErr = () => {
        if (!cancelled && myGen === mountGenRef.current) setLoadError(true);
      };

      if (!script) {
        script = document.createElement("script");
        script.id = TURNSTILE_SCRIPT_ID;
        script.src = TURNSTILE_SCRIPT_SRC;
        script.async = true;
        script.defer = true;
        document.head.appendChild(script);
      }

      script.addEventListener("load", handleLoad);
      script.addEventListener("error", handleErr);

      return () => {
        cancelled = true;
        mountGenRef.current += 1;
        script?.removeEventListener("load", handleLoad);
        script?.removeEventListener("error", handleErr);
        removeCurrentWidget();
      };
    }

    return () => {
      cancelled = true;
      mountGenRef.current += 1;
      removeCurrentWidget();
    };
  }, [siteKey]);

  React.useEffect(() => {
    if (resetNonce > 0 && widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.reset(widgetIdRef.current);
      } catch {
        // ignore reset errors
      }
    }
  }, [resetNonce]);

  return (
    <div
      data-testid="turnstile-challenge-panel"
      className="space-y-2 rounded-lg border border-border bg-secondary/40 p-3 text-xs"
    >
      <div className="flex items-center gap-2 font-medium text-foreground">
        <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-primary" />
        <span>Security Verification Required</span>
      </div>
      {siteKey ? (
        <>
          <div ref={containerRef} className="min-h-[65px]" />
          {loadError && (
            <p className="text-[11px] text-amber-700 dark:text-amber-300">
              Unable to load security verification widget. Check network connectivity and retry.
            </p>
          )}
        </>
      ) : (
        <p className="text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
          Security verification was requested by the authentication server, but{" "}
          <code>VITE_TURNSTILE_SITE_KEY</code> is not configured in this frontend build. Contact an
          Administrator before retrying.
        </p>
      )}
    </div>
  );
}
