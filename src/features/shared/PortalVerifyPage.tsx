import { useNavigate } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Button } from "@/components/ui/button";
import { useMockAuth } from "@/context/MockAuthContext";
import { VerifyDocumentPage } from "@/features/public/VerifyDocumentPage";
import { getHomeRouteForRole } from "@/features/shared/RolePortalGuard";
import type { UserRole } from "@/types/sgi";

export function getPortalVerifyBasePath(role: UserRole): string {
  switch (role) {
    case "admin":
      return "/admin/verify";
    case "mentor":
      return "/mentor/verify";
    default:
      return "/verify-report";
  }
}

export function PortalVerifyPage() {
  const { session } = useMockAuth();
  const navigate = useNavigate();
  const role: UserRole = session?.role ?? "student";
  const baseVerifyPath = getPortalVerifyBasePath(role);
  const homeRoute = getHomeRouteForRole(role);

  const handleBack = () => {
    const hasAppHistory =
      typeof window !== "undefined" &&
      typeof window.history?.state?.idx === "number" &&
      window.history.state.idx > 0;
    if (hasAppHistory) {
      navigate(-1);
      return;
    }
    navigate(homeRoute);
  };

  const subtitle =
    role === "admin"
      ? "Verify SGI QR codes and check printed PDF semester marks integrity against approved records."
      : role === "mentor"
        ? "Verify student report QR codes and printed PDF semester marks against approved records."
        : "Verify your official SGI report QR codes and printed PDF semester marks.";

  const portalLabel =
    role === "admin"
      ? "Admin Portal"
      : role === "mentor"
        ? "Mentor Portal"
        : "Student Portal";

  return (
    <AppShell
      portal={role}
      title="Document Verification"
      subtitle={subtitle}
      breadcrumbs={[
        { label: portalLabel, to: homeRoute },
        { label: "Document Verification" },
      ]}
    >
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleBack}
            className="h-8 gap-1.5 text-xs"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back
          </Button>
          <span className="text-[11px] text-muted-foreground">
            External verification remains publicly accessible at{" "}
            <span className="font-mono font-semibold text-foreground">/verify</span> without login.
          </span>
        </div>

        <VerifyDocumentPage embeddedInPortal portalBasePath={baseVerifyPath} />
      </div>
    </AppShell>
  );
}
