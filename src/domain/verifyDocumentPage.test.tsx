import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import {
  resolveManualLookupAction,
  resolvePdfVerificationParams,
  VerifyDocumentPage,
} from "@/features/public/VerifyDocumentPage";

describe("VerifyDocumentPage lookup switching and loading status", () => {
  it("navigates off an existing /verify/:id route when searching a new Report Number", () => {
    const action = resolveManualLookupAction({
      rawInput: " sgi/2026-27/s02/00099 ",
      routeVerificationId: "11112222333344445555666677778888",
      queryReportNo: "",
    });
    expect(action).toEqual({
      type: "navigate",
      to: "/verify?r=SGI%2F2026-27%2FS02%2F00099",
    });

    const rerunSameRNo = resolveManualLookupAction({
      rawInput: "SGI/2026-27/S02/00099",
      routeVerificationId: undefined,
      queryReportNo: "SGI/2026-27/S02/00099",
    });
    expect(rerunSameRNo).toEqual({
      type: "rerun",
      rNo: "SGI/2026-27/S02/00099",
    });

    const vidSwitch = resolveManualLookupAction({
      rawInput: "AABBCCDDEEFF00112233445566778899",
      routeVerificationId: "11112222333344445555666677778888",
      queryReportNo: "",
    });
    expect(vidSwitch).toEqual({
      type: "navigate",
      to: "/verify/aabbccddeeff00112233445566778899",
    });
  });

  it("prioritizes the uploaded PDF's extracted identifier over any stale viewed report, falling back cleanly when none exists", () => {
    const fromPdf = resolvePdfVerificationParams({
      extracted: { reportNumber: "SGI/2026-27/S02/00099" },
      lookupInput: "11112222333344445555666677778888",
      routeVerificationId: "11112222333344445555666677778888",
      currentResultReportNo: "SGI/2026-27/S03/00013",
    });
    expect(fromPdf).toEqual({
      rNo: "SGI/2026-27/S02/00099",
      nextLookupInput: "SGI/2026-27/S02/00099",
    });

    const fallbackToInput = resolvePdfVerificationParams({
      extracted: {},
      lookupInput: "SGI/2026-27/S02/00099",
      routeVerificationId: "11112222333344445555666677778888",
      currentResultReportNo: "SGI/2026-27/S03/00013",
    });
    expect(fallbackToInput).toEqual({
      rNo: "SGI/2026-27/S02/00099",
    });
  });

  it("renders 'Verifying report, please wait...' when loading a report via ?r= query", () => {
    const html = renderToStaticMarkup(
      <MemoryRouter initialEntries={["/verify?r=SGI%2F2026-27%2FS02%2F00099"]}>
        <Routes>
          <Route path="/verify" element={<VerifyDocumentPage />} />
          <Route path="/verify/:verificationId" element={<VerifyDocumentPage />} />
        </Routes>
      </MemoryRouter>
    );
    expect(html).toContain("Verifying report, please wait...");
    expect(html).toContain("SGI/2026-27/S02/00099");
  });
});
