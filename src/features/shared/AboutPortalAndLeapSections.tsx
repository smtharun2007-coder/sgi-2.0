import { Briefcase, Layers } from "lucide-react";

const PORTAL_HIGHLIGHTS = [
  {
    label: "Academics & Workflows",
    detail: "Semester registration, CAT/CA marks (out of 100), SGI calculation, and Mentor verification.",
  },
  {
    label: "Attendance & OD",
    detail: "Period-wise (H1–H7) and half-day (H1/H5) attendance logs with On-Duty (OD) proof review.",
  },
  {
    label: "Coding & SAP",
    detail: "Public LeetCode, HackerRank, CodeChef, W3Schools, and GitHub tracking, LeetCode Streak Guardian, and SAP points.",
  },
  {
    label: "Updates & Support",
    detail: "Targeted announcements, real-time/Web Push alerts, and tracked support tickets.",
  },
];

const LEAP_HIGHLIGHTS = [
  {
    label: "Registration Windows",
    detail: "Time-bound enrollment and activity windows per batch that lock automatically on closing.",
  },
  {
    label: "Enrollment & Coding Links",
    detail: "Willingness declaration linked with verified LeetCode and HackerRank profile URLs.",
  },
  {
    label: "PaCC Tiers & Training",
    detail: "Allocation into ELITE, SUPER, or ADVANCE tiers, training sessions, attendance, and mock tests.",
  },
  {
    label: "Controlled Updates",
    detail: "Edits to locked applications require a Modification Request approved by your Mentor or Admin.",
  },
];

export function AboutPortalAndLeapSections() {
  return (
    <>
      <div className="space-y-2 border-t border-border pt-4">
        <h3 className="flex items-center gap-1.5 text-sm font-bold text-foreground">
          <Layers className="h-4 w-4 text-primary" />
          About the SGI Portal (V2.2.2)
        </h3>
        <p className="text-xs leading-relaxed text-muted-foreground">
          <strong className="text-foreground">SGI V2.2.2</strong> connects Students, Faculty Mentors,
          and Administrators on one institutional platform for academic tracking, approvals, and
          career readiness.
        </p>
        <ul className="list-disc space-y-1.5 pl-4 text-xs text-muted-foreground">
          {PORTAL_HIGHLIGHTS.map((item) => (
            <li key={item.label}>
              <strong className="text-foreground">{item.label}</strong> – {item.detail}
            </li>
          ))}
        </ul>
      </div>

      <div className="space-y-2 border-t border-border pt-4">
        <h3 className="flex items-center gap-1.5 text-sm font-bold text-foreground">
          <Briefcase className="h-4 w-4 text-primary" />
          About LEAP &amp; PaCC
        </h3>
        <p className="text-xs leading-relaxed text-muted-foreground">
          <strong className="text-foreground">LEAP</strong> coordinates placement registration,{" "}
          <strong className="text-foreground">PaCC (Placement and Career Centre)</strong> tiering,
          skill training programmes, and mock assessments across batches.
        </p>
        <ul className="list-disc space-y-1.5 pl-4 text-xs text-muted-foreground">
          {LEAP_HIGHLIGHTS.map((item) => (
            <li key={item.label}>
              <strong className="text-foreground">{item.label}</strong> – {item.detail}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
