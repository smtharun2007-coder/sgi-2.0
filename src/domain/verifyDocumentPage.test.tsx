import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import {
  resolvePdfVerificationParams,
  VerifyDocumentPage,
} from "@/features/public/VerifyDocumentPage";

describe("VerifyDocumentPage QR-only validity & PDF correctness workflow", () => {
  it("renders without any manual Report Number or Verification ID search bar", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/verify"]}>
        <Routes>
          <Route path="/verify" element={<VerifyDocumentPage />} />
          <Route path="/verify/:verificationId" element={<VerifyDocumentPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(html).not.toContain("Enter Report Number");
    expect(html).not.toContain("Verify Document");
    expect(html).toContain("Step 1 · QR Validity Check");
    expect(html).toContain("Step 2 · PDF Correctness Check");
    expect(html).toContain("Upload Printed SGI PDF to Check Correctness");
  });

  it("shows 'Verifying report, please wait...' when loading from a scanned QR URL", () => {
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

  it("locks PDF correctness check to the scanned QR verificationId when on /verify/:verificationId, and auto-extracts when opened on /verify", () => {
    const lockedToQr = resolvePdfVerificationParams({
      extracted: { reportNumber: "SGI/2026-27/S02/00099", verificationId: "aaaa" },
      routeVerificationId: "11112222333344445555666677778888",
    });
    expect(lockedToQr).toEqual({
      vId: "11112222333344445555666677778888",
    });

    const directPdfUpload = resolvePdfVerificationParams({
      extracted: { reportNumber: "SGI/2026-27/S03/00013" },
      routeVerificationId: undefined,
    });
    expect(directPdfUpload).toEqual({
      rNo: "SGI/2026-27/S03/00013",
    });
  });
});
