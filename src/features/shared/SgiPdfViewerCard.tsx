import { Download, FileText, Maximize2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";

export function SgiPdfActionButtons({
  onOpenModal,
}: {
  onOpenModal: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="button"
        size="sm"
        className="h-8 gap-1.5 text-xs"
        onClick={onOpenModal}
      >
        <FileText className="h-3.5 w-3.5" />
        Preview SGI Documentation (PDF)
      </Button>
      <a
        href="/SGI.pdf"
        download="SGI.pdf"
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
      >
        <Download className="h-3.5 w-3.5 text-primary" />
        Download SGI.pdf
      </a>
    </div>
  );
}

export function SgiPdfInlineViewerCard({
  openModal,
  onOpenModalChange,
}: {
  openModal: boolean;
  onOpenModalChange: (open: boolean) => void;
}) {
  return (
    <>
      <Card>
        <CardHeader className="flex flex-col gap-2 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <CardTitle className="flex items-center gap-2 text-base">
            <FileText className="h-4 w-4 text-primary" />
            SGI Documentation (SGI.pdf)
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 text-xs"
              onClick={() => onOpenModalChange(true)}
            >
              <Maximize2 className="h-3.5 w-3.5" />
              Expand
            </Button>
            <a
              href="/SGI.pdf"
              download="SGI.pdf"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground hover:bg-accent"
            >
              <Download className="h-3.5 w-3.5 text-primary" />
              Download
            </a>
          </div>
        </CardHeader>
        <CardContent>
          <iframe
            src="/SGI.pdf#view=FitH"
            title="SGI Documentation PDF"
            className="h-[460px] w-full rounded-xl border border-border bg-white sm:h-[620px]"
          />
        </CardContent>
      </Card>

      <Dialog
        open={openModal}
        onOpenChange={onOpenModalChange}
        title="SGI Documentation (SGI.pdf)"
        description="Document preview with direct download."
        maxWidthClass="max-w-5xl"
        footer={
          <div className="flex items-center gap-2">
            <a
              href="/SGI.pdf"
              download="SGI.pdf"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-input bg-background px-3 text-xs font-medium text-foreground hover:bg-accent"
            >
              <Download className="h-3.5 w-3.5 text-primary" />
              Download SGI.pdf
            </a>
            <Button type="button" size="sm" onClick={() => onOpenModalChange(false)}>
              Close
            </Button>
          </div>
        }
      >
        <iframe
          src="/SGI.pdf#view=FitH"
          title="SGI Documentation PDF Modal"
          className="h-[75vh] w-full rounded-lg border border-border bg-white"
        />
      </Dialog>
    </>
  );
}
