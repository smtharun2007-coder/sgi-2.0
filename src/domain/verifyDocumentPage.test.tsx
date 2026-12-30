import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { parseQrVerificationPayload } from "@/features/public/QrCameraScannerPanel";
import {
  resolvePdfVerificationParams,
  resolveVerifyNavigationContext,
  VerifyDocumentPage,
} from "@/features/public/VerifyDocumentPage";
import { getPortalVerifyBasePath } from "@/features/shared/PortalVerifyPage";

describe("VerifyDocumentPage complete redesign (QR validity + camera scan + PDF upload)", () => {
  it("renders hero, Scan QR CTA, locked Step 2 notice, and footer without PDF upload or manual input before QR verification", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/verify"]}>
        <Routes>
          <Route path="/verify" element={<VerifyDocumentPage />} />
          <Route path="/verify/:verificationId" element={<VerifyDocumentPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(html).toContain("Document Verification");
    expect(html).toContain(
      "Verify the authenticity of academic performance reports issued through Student Growth Index."
    );
    expect(html).toContain("Scan QR");
    expect(html).toContain("Scan QR with Camera");
    expect(html).toContain("Step 1 · QR Validity Check");
    expect(html).toContain("Step 2 · PDF Correctness &amp; Marks Check");
    expect(html).toContain("Locked — complete Step 1 QR verification first");
    expect(html).toContain("support.tgsgi@gmail.com");
    expect(html).toContain("Copyright © 2026 Student Growth Index (SGI).");
    expect(html).not.toContain("Upload Printed PDF");
    expect(html).not.toContain("Select Printed PDF");
    expect(html).not.toContain("Print Summary");
    expect(html).not.toContain("Save Copy");
    expect(html).not.toContain("Enter Report Number");
    expect(html).not.toContain("Verify Document");
  });

  it("resolves logged-in vs public Back/Portal routes and portal verification base paths cleanly", () => {
    expect(getPortalVerifyBasePath("student")).toBe("/verify-report");
    expect(getPortalVerifyBasePath("mentor")).toBe("/mentor/verify");
    expect(getPortalVerifyBasePath("admin")).toBe("/admin/verify");

    expect(
      resolveVerifyNavigationContext({
        embeddedInPortal: false,
        session: null,
        previewAuthEnabled: false,
      })
    ).toEqual({
      baseVerifyPath: "/verify",
      portalHomeRoute: null,
      isLoggedIn: false,
    });

    expect(
      resolveVerifyNavigationContext({
        embeddedInPortal: false,
        session: { role: "mentor", authMode: "supabase", accountStatus: "Active" },
        previewAuthEnabled: false,
      })
    ).toEqual({
      baseVerifyPath: "/verify",
      portalHomeRoute: "/mentor/dashboard",
      isLoggedIn: true,
    });

    expect(
      resolveVerifyNavigationContext({
        embeddedInPortal: true,
        portalBasePath: "/admin/verify",
        session: { role: "admin", authMode: "supabase", accountStatus: "Active" },
        previewAuthEnabled: false,
      })
    ).toEqual({
      baseVerifyPath: "/admin/verify",
      portalHomeRoute: "/admin/dashboard",
      isLoggedIn: true,
    });
  });

  it("shows 'Verifying report, please wait...' when opened from a scanned QR verification URL", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/verify/19e9a6e908c34f599782ca64e676bd67"]}>
        <Routes>
          <Route path="/verify" element={<VerifyDocumentPage />} />
          <Route path="/verify/:verificationId" element={<VerifyDocumentPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(html).toContain("Verifying report, please wait...");
  });

  it("parses valid SGI QR URLs and bare 32-hex IDs while rejecting non-SGI QR codes cleanly", () => {
    expect(
      parseQrVerificationPayload("https://tgsgi.vercel.app/verify/19E9A6E908C34F599782CA64E676BD67")
    ).toEqual({
      type: "verificationId",
      value: "19e9a6e908c34f599782ca64e676bd67",
    });

    expect(parseQrVerificationPayload("19e9a6e908c34f599782ca64e676bd67")).toEqual({
      type: "verificationId",
      value: "19e9a6e908c34f599782ca64e676bd67",
    });

    const invalid = parseQrVerificationPayload("https://evil.example.com/phish");
    expect(invalid.type).toBe("invalid");
  });

  it("locks PDF correctness check to the scanned QR verificationId on /verify/:id and auto-extracts on /verify", () => {
    expect(
      resolvePdfVerificationParams({
        extracted: { reportNumber: "SGI/2026-27/S02/00099", verificationId: "aaaa" },
        routeVerificationId: "11112222333344445555666677778888",
      })
    ).toEqual({
      vId: "11112222333344445555666677778888",
    });

    expect(
      resolvePdfVerificationParams({
        extracted: { reportNumber: "SGI/2026-27/S03/00013" },
        routeVerificationId: undefined,
      })
    ).toEqual({
      rNo: "SGI/2026-27/S03/00013",
    });
  });
});
