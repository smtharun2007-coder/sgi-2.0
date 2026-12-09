import { AppShell } from "@/components/layout/AppShell";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export function LegalPage() {
  return (
    <AppShell
      title="Legal & Copyright"
      subtitle="Platform Licensing, Data Governance & Attribution"
      breadcrumbs={[{ label: "Student Portal", to: "/dashboard" }, { label: "Legal & Copyright" }]}
    >
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Copyright &amp; Platform Notice</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-xs leading-relaxed text-muted-foreground">
          <p className="text-foreground">
            <strong>SGI 2.0</strong> (Student Growth Index) &copy; {new Date().getFullYear()}{" "}
            <strong>TH GROUPS</strong>. All rights reserved.
          </p>
          <p>
            Student academic records, attendance metrics, and institutional assessments
            displayed in this frontend preview use clearly labelled mock data. Official
            student authorization and verification rules are enforced exclusively upon
            backend integration.
          </p>
        </CardContent>
      </Card>
    </AppShell>
  );
}
