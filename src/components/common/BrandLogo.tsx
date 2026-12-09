import { cn } from "@/lib/utils";

interface BrandLogoProps {
  compact?: boolean;
  className?: string;
}

/**
 * Renders the SGI emblem (sgi_icon.png) next to the SGI navigation link
 * on the left of the dashboards without distorting the source artwork.
 */
export function BrandLogo({ compact = false, className }: BrandLogoProps) {
  return (
    <div className={cn("flex items-center gap-2.5", className)}>
      <img
        src="/assets/branding/sgi_icon.png"
        alt="SGI Icon"
        className="h-9 w-9 shrink-0 rounded-lg border border-border/70 object-cover shadow-xs"
      />
      {!compact && (
        <div className="flex flex-col leading-none">
          <span className="font-display text-sm font-bold tracking-tight text-foreground">
            SGI
          </span>
          <span className="mt-0.5 text-[10px] font-medium uppercase tracking-[0.14em] text-muted-foreground/80">
            TH GROUPS
          </span>
        </div>
      )}
    </div>
  );
}
