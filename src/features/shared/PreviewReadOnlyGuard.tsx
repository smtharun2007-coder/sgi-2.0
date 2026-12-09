import { AlertTriangle, Lock } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { isPreviewAuthEnabled } from "@/lib/supabase";
import type { MockUserSession } from "@/types/sgi";

/**
 * Returns true only when the active runtime explicitly enables local preview mode
 * AND the signed-in session is a preview session (never for live Supabase sessions
 * or production builds where `isPreviewAuthEnabled()` is false).
 */
export function canMutatePreviewModule(
  session: MockUserSession | null | undefined,
  previewEnabled: boolean = isPreviewAuthEnabled()
): boolean {
  if (!previewEnabled) return false;
  if (!session) return false;
  return session.authMode !== "supabase";
}

/**
 * Standard non-misleading banner for modules whose backend Supabase tables/RPCs
 * are not yet live-wired on the client. Keeps UI inspectable in Read-Only Preview
 * while preventing mock mutations from masquerading as saved institutional state.
 */
export function ReadOnlyPreviewBanner({
  moduleName,
  description,
}: {
  moduleName: string;
  description?: string;
}) {
  return (
    <div
      role="status"
      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-900 dark:text-amber-200"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div className="space-y-0.5">
          <p className="font-semibold">
            {moduleName} — Read-only Preview (Live Backend Integration Pending)
          </p>
          <p className="text-[11px] opacity-90">
            {description ??
              "Sample preview metrics and layouts are displayed for reference only. Create, update, approve, and delete actions are disabled in live/production sessions until full Supabase wiring is active."}
          </p>
        </div>
      </div>
      <Badge variant="outline" className="gap-1 border-amber-500/50 bg-background/80 text-[10px]">
        <Lock className="h-3 w-3" /> Read-only Preview
      </Badge>
    </div>
  );
}
