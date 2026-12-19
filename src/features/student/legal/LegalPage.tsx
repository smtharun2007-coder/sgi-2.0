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
            <strong>SGI V2.2.2</strong> (Student Growth Index) &copy; {new Date().getFullYear()}{" "}
            <strong>TH GROUPS</strong>. All rights reserved.
          </p>
          <p>
            Official student academic records, CAT &amp; Final CA marks, period
            attendance logs, SAP/LEAP milestones, and SGI evaluations are verified
            and governed by authorized Faculty Mentors and Institutional
            Administrators through role-based access controls.
          </p>
        </CardContent>
      </Card>
    </AppShell>
  );
}
