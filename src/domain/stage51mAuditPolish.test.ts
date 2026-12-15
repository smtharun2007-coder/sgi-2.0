import fs from "node:fs";
import path from "node:path";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { NotificationProvider } from "@/context/NotificationContext";
import { ThemeProvider } from "@/context/ThemeContext";
import {
  downloadDocumentAsset,
  DocumentPreviewModal,
} from "@/features/shared/DocumentViewer";
import { AchievementsCodingPage } from "@/features/student/achievements/AchievementsCodingPage";
import { AdminSapPage } from "@/features/admin/sap/AdminSapPage";
import { MentorSapPage } from "@/features/mentor/sap/MentorSapPage";
import { MentorLeapPage } from "@/features/mentor/leap/MentorLeapPage";
import { missingConfigPublicCorsResponse } from "../../supabase/functions/_shared/publicEndpoint";

vi.mock("@/context/MockAuthContext", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useMockAuth: () => ({
      session: {
        role: "admin",
        authMode: "supabase",
        identifier: "ADMIN-001",
        name: "Test Admin",
        department: "CSE",
        email: "admin@kec.edu",
      },
      authLoading: false,
      previewAuthEnabled: false,
    }),
  };
});

vi.mock("@/hooks/usePortalQuery", () => ({
  usePortalQuery: () => ({
    data: {
      students: [],
      programmes: [],
      sessions: [],
      tests: [],
    },
    loading: false,
    error: null,
    reload: async () => undefined,
  }),
}));

const ROOT = process.cwd();

describe("Stage 5.1M — Final Non-Critical Audit Polish", () => {
  it("renders preview-only mutation buttons as disabled in non-preview/live safety boundary and keeps read-only controls enabled", () => {
    const previewOnlyPages = [
      ["AchievementsCodingPage", React.createElement(AchievementsCodingPage)],
      ["MentorLeapPage", React.createElement(MentorLeapPage)],
    ] as const;

    const wrapRender = (el: React.ReactElement) =>
      renderToStaticMarkup(
        React.createElement(
          ThemeProvider,
          null,
          React.createElement(
            MemoryRouter,
            null,
            React.createElement(NotificationProvider, null, el)
          )
        )
      );

    for (const [_name, el] of previewOnlyPages) {
      const html = wrapRender(el);
      expect(html).toContain("Read-only Preview");
      expect(html).toContain("disabled");
    }
    // Live SAP pages do NOT render Read-only Preview in authenticated supabase mode,
    // and still disable mutations safely when no batches / wrong role.
    const adminSapHtml = wrapRender(React.createElement(AdminSapPage));
    expect(adminSapHtml).not.toContain("Read-only Preview");
    expect(adminSapHtml).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Create &amp; Open SAP Semester/);

    const mentorSapHtml = wrapRender(React.createElement(MentorSapPage));
    expect(mentorSapHtml).not.toContain("Read-only Preview");

    // Check that rendered AchievementsCodingPage disables "Refresh All" & "Submit for Mentor Verification"
    const codingHtml = wrapRender(React.createElement(AchievementsCodingPage));
    expect(codingHtml).toContain("Read-only Preview");
    expect(codingHtml).toContain("Refresh All");
    expect(codingHtml).toMatch(/<button[^>]*disabled=""[^>]*>[\s\S]*?Refresh All/);

    // Verify source files combine disabled={!canMutate} with callback guards for preview controls
    for (const rel of [
      "src/features/student/achievements/AchievementsCodingPage.tsx",
      "src/features/mentor/leap/MentorLeapPage.tsx",
      "src/features/admin/sap/AdminSapPage.tsx",
      "src/features/mentor/sap/MentorSapPage.tsx",
      "src/features/student/achievements/SapStudentSection.tsx",
    ]) {
      const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
      expect(src).toContain("disabled={!canMutate");
      expect(src).toContain("if (!canMutate)");
    }

    // Specific controls requested in Stage 5.1M
    const codingSrc = fs.readFileSync(
      path.join(ROOT, "src/features/student/achievements/AchievementsCodingPage.tsx"),
      "utf8"
    );
    expect(codingSrc).toMatch(/disabled=\{!canMutate\}[^>]*>[\s\S]*?Submit for Mentor Verification/);
    expect(codingSrc).toMatch(/disabled=\{!canMutate\}[^>]*onClick=[\s\S]*?Confirm Ownership/);
  });

  it("enforces consistent CORS headers on missing-config responses across public auth Edge functions", async () => {
    const configuredOrigins = "https://sgi.kec.edu.in/, https://portal.sgi.edu///";

    // 1. Allowed origin + trailing-slash normalization -> 500 with matching ACAO
    const allowedRes = missingConfigPublicCorsResponse(
      new Request("https://edge.local/auth-login", {
        method: "POST",
        headers: { Origin: "https://sgi.kec.edu.in" },
      }),
      configuredOrigins
    );
    expect(allowedRes.status).toBe(500);
    expect(allowedRes.headers.get("Access-Control-Allow-Origin")).toBe("https://sgi.kec.edu.in");
    expect(allowedRes.headers.get("Access-Control-Allow-Origin")).not.toBe("*");
    const allowedBody = await allowedRes.json();
    expect(allowedBody.code).toBe("SERVER_CONFIG_ERROR");

    // 2. OPTIONS preflight for allowed origin -> 204 with CORS headers
    const preflightRes = missingConfigPublicCorsResponse(
      new Request("https://edge.local/student-register", {
        method: "OPTIONS",
        headers: { Origin: "https://portal.sgi.edu/" },
      }),
      configuredOrigins
    );
    expect(preflightRes.status).toBe(204);
    expect(preflightRes.headers.get("Access-Control-Allow-Origin")).toBe("https://portal.sgi.edu");

    // 3. Disallowed origin -> 403 FORBIDDEN_ORIGIN with no ACAO header
    const badOriginRes = missingConfigPublicCorsResponse(
      new Request("https://edge.local/student-registration-status", {
        method: "POST",
        headers: { Origin: "https://evil.example" },
      }),
      configuredOrigins
    );
    expect(badOriginRes.status).toBe(403);
    expect(badOriginRes.headers.get("Access-Control-Allow-Origin")).toBeNull();
    expect((await badOriginRes.json()).code).toBe("FORBIDDEN_ORIGIN");

    // 4. Empty SGI_ALLOWED_ORIGINS -> 500 with no wildcard ACAO
    const unconfiguredRes = missingConfigPublicCorsResponse(
      new Request("https://edge.local/auth-login", {
        method: "POST",
        headers: { Origin: "https://sgi.kec.edu.in" },
      }),
      ""
    );
    expect(unconfiguredRes.status).toBe(500);
    expect(unconfiguredRes.headers.get("Access-Control-Allow-Origin")).toBeNull();

    // 5. All three public auth index.ts files delegate missing credentials to missingConfigPublicCorsResponse
    for (const fn of ["auth-login", "student-register", "student-registration-status"]) {
      const idxSrc = fs.readFileSync(path.join(ROOT, `supabase/functions/${fn}/index.ts`), "utf8");
      expect(idxSrc).toContain("missingConfigPublicCorsResponse");
      expect(idxSrc).toContain("SGI_ALLOWED_ORIGINS");
    }
  });

  it("eliminates synthetic HTML/TXT fallback from DocumentViewer for unresolved documents", async () => {
    const viewerSrc = fs.readFileSync(
      path.join(ROOT, "src/features/shared/DocumentViewer.tsx"),
      "utf8"
    );
    expect(viewerSrc).not.toContain("buildSampleDocumentHtml");
    expect(viewerSrc).not.toContain("srcDoc={");
    expect(viewerSrc).not.toContain("text/plain;charset=utf-8");

    await expect(
      downloadDocumentAsset({ name: "missing-ca.pdf", url: undefined })
    ).rejects.toThrow(/unavailable/i);
    await expect(
      downloadDocumentAsset({ name: "missing-ca.pdf", url: null })
    ).rejects.toThrow(/unavailable/i);

    const rendered = renderToStaticMarkup(
      React.createElement(DocumentPreviewModal, {
        doc: { name: "missing-ca.pdf", url: undefined },
        onClose: () => undefined,
      })
    );
    expect(rendered).not.toContain("DOCUMENT PREVIEW");
    expect(rendered).not.toContain("srcDoc");
  });
});
