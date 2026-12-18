/**
 * Extracts the JSON `{ error }` payload from a non-2xx `supabase.functions.invoke` error
 * so callers surface actionable messages instead of the generic
 * `"Edge Function returned a non-2xx status code"` wrapper.
 */
export async function extractEdgeInvokeErrorMessage(
  error: unknown,
  fallback: string
): Promise<string> {
  const errObj = (error ?? {}) as {
    message?: string;
    context?: {
      json?: () => Promise<unknown>;
      text?: () => Promise<string>;
      clone?: () => { json?: () => Promise<unknown>; text?: () => Promise<string> };
    };
  };

  const ctx =
    errObj.context && typeof errObj.context.clone === "function"
      ? errObj.context.clone()
      : errObj.context;

  if (ctx && typeof ctx.json === "function") {
    try {
      const parsed = (await ctx.json()) as { error?: unknown; message?: unknown };
      if (typeof parsed?.error === "string" && parsed.error.trim()) {
        return parsed.error.trim();
      }
      if (typeof parsed?.message === "string" && parsed.message.trim()) {
        return parsed.message.trim();
      }
    } catch {
      // fall through
    }
  }

  if (typeof errObj.message === "string" && errObj.message.trim()) {
    return errObj.message.trim();
  }
  return fallback;
}
