import { afterEach, describe, expect, it } from "vitest";
import { buildCsvContent, escapeCsvCell } from "@/utils/exportCsv";
import { computeAdminOverviewAnalytics } from "@/services/adminAnalyticsService";
import {
  applyControlledSgiRuleVersion,
  createAcademicYear,
  createAdminUser,
  createBatchConfig,
  createInstitutionalSemester,
  createSubjectConfig,
  loadAdminGovernanceState,
  reassignStudentMentor,
  resetAdminGovernanceForTests,
  setAccountStatus,
  updateAdminUser,
  updateInstitutionalSemesterStatus,
  updateSystemGovernanceSettings,
} from "@/services/adminGovernanceStore";

describe("adminGovernanceStore & security controls", () => {
  afterEach(() => {
    resetAdminGovernanceForTests();
  });

  it("manages user lifecycle, prevents self-demotion, preserves records on suspend, and logs audits", () => {
    const created = createAdminUser(
      {
        role: "student",
        identifier: "23CSE101",
        name: "Kaviya Priya",
        email: "kaviya.p@student.thgroups.edu",
        phone: "+91 98400 12345",
        department: "CSE",
        yearLabel: "II Year",
        section: "A",
        batchNo: "11TCS20",
        currentSemester: 3,
        assignedMentorCode: "MTR-CSE-014",
      },
      "ADMIN-001"
    );
    expect(created.identifier).toBe("23CSE101");

    // Duplicate ID rejected
    expect(() =>
      createAdminUser(
        {
          role: "student",
          identifier: "23CSE101",
          name: "Duplicate",
          email: "dup@student.thgroups.edu",
          phone: "",
          department: "CSE",
          yearLabel: "II Year",
          section: "A",
          batchNo: "11TCS20",
          currentSemester: 3,
        },
        "ADMIN-001"
      )
    ).toThrow(/already exists/i);

    // Self-demotion or self-suspension blocked
    const adminRow = loadAdminGovernanceState().users.find((u) => u.role === "admin")!;
    expect(() =>
      updateAdminUser(adminRow.id, { role: "student" }, adminRow.identifier)
    ).toThrow(/own role/i);
    expect(() =>
      setAccountStatus(adminRow.id, "Suspended", adminRow.identifier, "Self test")
    ).toThrow(/own active account/i);

    // Mentor reassignment + suspension with mandatory reason preserves record
    const reassigned = reassignStudentMentor(
      created.id,
      "MTR-ECE-003",
      "ADMIN-001",
      "Temporary advisor shift"
    );
    expect(reassigned.assignedMentorCode).toBe("MTR-ECE-003");

    const suspended = setAccountStatus(
      created.id,
      "Suspended",
      "ADMIN-001",
      "Disciplinary review"
    );
    expect(suspended.accountStatus).toBe("Suspended");
    expect(
      loadAdminGovernanceState().users.some((u) => u.id === created.id)
    ).toBe(true);

    const logs = loadAdminGovernanceState().auditLogs;
    expect(logs.some((l) => l.action === "USER_CREATED" && l.entityId === "23CSE101")).toBe(true);
    expect(logs.some((l) => l.action === "ACCOUNT_SUSPENDED" && l.entityId === "23CSE101")).toBe(
      true
    );
  });

  it("validates batches, academic years, semester lifecycle reopens, and subjects", () => {
    const ay = createAcademicYear(
      {
        label: "2027 – 2028",
        startDate: "2027-07-01",
        endDate: "2028-05-31",
        status: "UPCOMING",
      },
      "ADMIN-001"
    );
    const batch = createBatchConfig(
      {
        batchNo: "12TCS21",
        academicYearId: ay.id,
        academicYearLabel: ay.label,
        department: "CSE",
        yearLabel: "II Year",
        section: "B",
        semesterNo: 3,
        assignedMentorCode: "MTR-CSE-014",
        status: "ACTIVE",
      },
      "ADMIN-001"
    );
    expect(batch.batchNo).toBe("12TCS21");

    const sem = createInstitutionalSemester(
      {
        academicYearLabel: ay.label,
        semesterNo: 3,
        department: "CSE",
        batchNo: "12TCS21",
        startDate: "2027-07-10",
        endDate: "2027-11-30",
        status: "OPEN",
      },
      "ADMIN-001"
    );

    const closed = updateInstitutionalSemesterStatus(
      sem.id,
      "CLOSED",
      "ADMIN-001",
      "End of semester exams concluded"
    );
    expect(closed.status).toBe("CLOSED");

    const reopened = updateInstitutionalSemesterStatus(
      sem.id,
      "OPEN",
      "ADMIN-001",
      "CA correction window"
    );
    expect(reopened.status).toBe("OPEN");
    expect(reopened.reopenCount).toBe(1);

    const sub = createSubjectConfig(
      {
        code: "CS3601",
        fullName: "Cloud Computing",
        shortName: "CC",
        subjectType: "Theory",
        credits: 4,
        semesterNo: 6,
        department: "CSE",
        batchNo: "12TCS21",
        facultyName: "Dr. Meenakshi Sundaram",
        isActive: true,
      },
      "ADMIN-001"
    );
    expect(sub.code).toBe("CS3601");
  });

  it("enforces SGI rule weight validation, archives prior version, and audits settings", () => {
    expect(() =>
      applyControlledSgiRuleVersion(
        {
          academicWeightPct: 50,
          skillsWeightPct: 20,
          projectsWeightPct: 10,
          activitiesWeightPct: 20,
          disciplineWeightPct: 10,
          cat1MaxMarks: 50,
          cat2MaxMarks: 50,
          cat3MaxMarks: 100,
          caMaxMarks: 100,
          attendanceWarningPct: 75,
          attendanceExcellentPct: 90,
          projectsEnabled: true,
          notes: "Invalid sum 110",
        },
        "ADMIN-001"
      )
    ).toThrow(/100%/);

    expect(() =>
      applyControlledSgiRuleVersion(
        {
          academicWeightPct: 45,
          skillsWeightPct: 20,
          projectsWeightPct: 5,
          activitiesWeightPct: 20,
          disciplineWeightPct: 10,
          cat1MaxMarks: 50,
          cat2MaxMarks: 50,
          cat3MaxMarks: 100,
          caMaxMarks: 100,
          attendanceWarningPct: 75,
          attendanceExcellentPct: 90,
          projectsEnabled: true,
          notes: "Cannot reduce mandatory Projects weight",
        },
        "ADMIN-001"
      )
    ).toThrow(/Projects/i);

    const v2 = applyControlledSgiRuleVersion(
      {
        academicWeightPct: 40,
        skillsWeightPct: 20,
        projectsWeightPct: 10,
        activitiesWeightPct: 20,
        disciplineWeightPct: 10,
        cat1MaxMarks: 60,
        cat2MaxMarks: 50,
        cat3MaxMarks: 100,
        caMaxMarks: 100,
        attendanceWarningPct: 75,
        attendanceExcellentPct: 90,
        projectsEnabled: true,
        notes: "Academic Council circular AC-2026-09",
      },
      "ADMIN-001"
    );
    expect(v2.versionNumber).toBe(2);
    expect(loadAdminGovernanceState().sgiRuleVersions.filter((v) => v.isActive)).toHaveLength(1);

    updateSystemGovernanceSettings(
      { sessionTimeoutMinutes: 45 },
      "ADMIN-001",
      "Security hardening review"
    );
    expect(loadAdminGovernanceState().settings.sessionTimeoutMinutes).toBe(45);
  });

  it("computes filtered institutional analytics accurately and escapes CSV formulas", () => {
    const full = computeAdminOverviewAnalytics();
    expect(full.institution.totalStudents).toBeGreaterThanOrEqual(4);
    expect(full.academic.avgSgi).toBeGreaterThan(0);

    const eceOnly = computeAdminOverviewAnalytics({
      academicYear: "All",
      department: "ECE",
      yearLabel: "All",
      section: "All",
      semesterNo: "All",
      batchNo: "All",
    });
    expect(eceOnly.institution.totalStudents).toBe(1);
    expect(eceOnly.institution.totalDepartments).toBe(1);

    expect(escapeCsvCell("=CMD('calc')")).toBe("'=CMD('calc')");
    expect(escapeCsvCell("+SUM(A1:A2)")).toBe("'+SUM(A1:A2)");
    const csv = buildCsvContent(["Col"], [["-1+1"]]);
    expect(csv).toContain("'-1+1");
  });
});
