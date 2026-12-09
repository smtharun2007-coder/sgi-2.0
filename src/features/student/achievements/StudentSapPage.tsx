import { AppShell } from "@/components/layout/AppShell";
import { SapStudentSection } from "@/features/student/achievements/SapStudentSection";

export function StudentSapPage() {
  return (
    <AppShell
      title="Student Activity Points (SAP)"
      subtitle="2026–27 KEC 9-Category Assessment, Google Drive Proof Verification & A4 Print Report"
      breadcrumbs={[
        { label: "Student Portal", to: "/dashboard" },
        { label: "SAP Activity Points" },
      ]}
    >
      <SapStudentSection />
    </AppShell>
  );
}
