import * as React from "react";
import { Extension } from "@tiptap/core";
import Highlight from "@tiptap/extension-highlight";
import Image from "@tiptap/extension-image";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import TextAlign from "@tiptap/extension-text-align";
import {
  BackgroundColor,
  Color,
  FontSize,
  TextStyle,
} from "@tiptap/extension-text-style";
import StarterKit from "@tiptap/starter-kit";
import { EditorContent, useEditor } from "@tiptap/react";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Eraser,
  Highlighter,
  ImagePlus,
  Indent,
  Italic,
  Link2,
  Link2Off,
  List,
  ListOrdered,
  Outdent,
  Palette,
  Redo2,
  Strikethrough,
  Subscript as SubscriptIcon,
  Superscript as SuperscriptIcon,
  Underline as UnderlineIcon,
  Undo2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  isSafeHyperlinkUrl,
  isSafeImageSource,
  sanitizeAnnouncementHtml,
  validateAnnouncementImageFile,
} from "@/domain/announcementSanitizer";
import { cn } from "@/lib/utils";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    indentBlock: {
      indent: () => ReturnType;
      outdent: () => ReturnType;
    };
  }
}

/**
 * Custom indentation extension supporting paragraphs, headings, and blockquotes cleanly.
 */
const IndentExtension = Extension.create({
  name: "indentBlock",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading", "blockquote"],
        attributes: {
          indent: {
            default: 0,
            parseHTML: (element) => {
              const ml = element.style.marginLeft;
              if (!ml) return 0;
              const px = Number.parseInt(ml, 10);
              return Number.isNaN(px) ? 0 : Math.min(6, Math.max(0, Math.round(px / 24)));
            },
            renderHTML: (attributes) => {
              const level = Number(attributes.indent ?? 0);
              if (!level || level <= 0) return {};
              return { style: `margin-left: ${level * 24}px` };
            },
          },
        },
      },
    ];
  },
  addCommands() {
    return {
      indent:
        () =>
        ({ editor, state, dispatch }) => {
          if (editor.can().sinkListItem("listItem")) {
            return editor.commands.sinkListItem("listItem");
          }
          const { selection, tr } = state;
          let modified = false;
          state.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
            if (["paragraph", "heading", "blockquote"].includes(node.type.name)) {
              const cur = Number(node.attrs.indent ?? 0);
              if (cur < 6) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: cur + 1 });
                modified = true;
              }
            }
          });
          if (modified && dispatch) dispatch(tr);
          return modified;
        },
      outdent:
        () =>
        ({ editor, state, dispatch }) => {
          if (editor.can().liftListItem("listItem")) {
            return editor.commands.liftListItem("listItem");
          }
          const { selection, tr } = state;
          let modified = false;
          state.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
            if (["paragraph", "heading", "blockquote"].includes(node.type.name)) {
              const cur = Number(node.attrs.indent ?? 0);
              if (cur > 0) {
                tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: cur - 1 });
                modified = true;
              }
            }
          });
          if (modified && dispatch) dispatch(tr);
          return modified;
        },
    };
  },
});

const FONT_SIZES = [
  { label: "Small (12px)", value: "12px" },
  { label: "Normal (14px)", value: "14px" },
  { label: "Medium (16px)", value: "16px" },
  { label: "Large (18px)", value: "18px" },
  { label: "X-Large (24px)", value: "24px" },
];

const TEXT_COLORS = [
  "#1a1a2e",
  "#e94560",
  "#197b5e",
  "#2563eb",
  "#d97706",
  "#7c3aed",
  "#dc2626",
  "#ffffff",
];

const HIGHLIGHT_COLORS = [
  "#fef08a",
  "#bbf7d0",
  "#bfdbfe",
  "#fecdd3",
  "#fde68a",
  "#e9d5ff",
];

interface ToolbarButtonProps {
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  title: string;
  children: React.ReactNode;
}

function ToolbarBtn({ active, disabled, onClick, title, children }: ToolbarButtonProps) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
      className={cn(
        "inline-flex h-7 w-7 items-center justify-center rounded-md border text-xs transition-colors disabled:opacity-40",
        active
          ? "border-primary bg-primary text-primary-foreground"
          : "border-transparent text-muted-foreground hover:border-border hover:bg-muted hover:text-foreground"
      )}
    >
      {children}
    </button>
  );
}

/**
 * Safely renders sanitized announcement rich-text HTML with consistent typography across Student, Mentor & Admin views.
 */
export function RichTextContent({
  html,
  className,
}: {
  html: string;
  className?: string;
}) {
  const safeHtml = React.useMemo(() => sanitizeAnnouncementHtml(html), [html]);
  return (
    <div
      className={cn("sgi-rte-content text-xs leading-relaxed text-foreground", className)}
      dangerouslySetInnerHTML={{ __html: safeHtml }}
    />
  );
}

interface RichTextEditorProps {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
}

/**
 * Full-featured TipTap Rich Text Editor supporting formatting, headings, lists, indent,
 * colors, highlights, font sizes, alignment, safe links, safe images, undo/redo, and clear formatting.
 */
export function RichTextEditor({
  value,
  onChange,
}: RichTextEditorProps) {
  const [linkDialogOpen, setLinkDialogOpen] = React.useState(false);
  const [linkUrl, setLinkUrl] = React.useState("https://");
  const [linkError, setLinkError] = React.useState("");

  const [imageDialogOpen, setImageDialogOpen] = React.useState(false);
  const [imageUrl, setImageUrl] = React.useState("");
  const [imageAlt, setImageAlt] = React.useState("");
  const [imageError, setImageError] = React.useState("");

  const [colorMenuOpen, setColorMenuOpen] = React.useState<"text" | "highlight" | null>(
    null
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            target: "_blank",
            rel: "noopener noreferrer",
          },
          validate: (href) => isSafeHyperlinkUrl(href),
        },
      }),
      Subscript,
      Superscript,
      TextStyle,
      Color,
      BackgroundColor,
      FontSize,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ["heading", "paragraph"] }),
      IndentExtension,
      Image.configure({
        inline: false,
        allowBase64: true,
        HTMLAttributes: {
          class: "max-h-72 max-w-full rounded-lg border border-border my-2",
        },
      }),
    ],
    content: sanitizeAnnouncementHtml(value),
    editorProps: {
      attributes: {
        class:
          "sgi-rte-content min-h-[190px] max-h-[380px] overflow-y-auto px-3.5 py-3 text-xs text-foreground focus:outline-none",
      },
    },
    onUpdate: ({ editor: ed }) => {
      onChange(sanitizeAnnouncementHtml(ed.getHTML()));
    },
  });

  // Sync external edits (e.g., loading an existing announcement into Edit mode or resetting on publish)
  React.useEffect(() => {
    if (!editor) return;
    const normalizedIncoming = sanitizeAnnouncementHtml(value);
    if (normalizedIncoming !== editor.getHTML()) {
      editor.commands.setContent(normalizedIncoming, { emitUpdate: false });
    }
  }, [value, editor]);

  if (!editor) {
    return (
      <div className="h-52 animate-pulse rounded-xl border border-input bg-muted/30" />
    );
  }

  const currentHeadingValue = editor.isActive("heading", { level: 1 })
    ? "h1"
    : editor.isActive("heading", { level: 2 })
      ? "h2"
      : editor.isActive("heading", { level: 3 })
        ? "h3"
        : "p";

  const handleHeadingSelect = (val: string) => {
    if (val === "p") editor.chain().focus().setParagraph().run();
    else if (val === "h1") editor.chain().focus().setHeading({ level: 1 }).run();
    else if (val === "h2") editor.chain().focus().setHeading({ level: 2 }).run();
    else if (val === "h3") editor.chain().focus().setHeading({ level: 3 }).run();
  };

  const openLinkDialog = () => {
    const existingHref = editor.getAttributes("link").href as string | undefined;
    setLinkUrl(existingHref || "https://");
    setLinkError("");
    setLinkDialogOpen(true);
  };

  const applyLink = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSafeHyperlinkUrl(linkUrl)) {
      setLinkError("Enter a safe URL starting with https://, http://, mailto:, or /.");
      return;
    }
    editor
      .chain()
      .focus()
      .extendMarkRange("link")
      .setLink({ href: linkUrl.trim() })
      .run();
    setLinkDialogOpen(false);
  };

  const applyImageUrl = (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSafeImageSource(imageUrl)) {
      setImageError("Enter a safe HTTPS/HTTP image URL or upload an image (<= 5 MB).");
      return;
    }
    editor
      .chain()
      .focus()
      .setImage({ src: imageUrl.trim(), alt: imageAlt.trim() || "Announcement image" })
      .run();
    setImageDialogOpen(false);
    setImageUrl("");
    setImageAlt("");
  };

  const handleImageFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      validateAnnouncementImageFile(file);
      setImageError("");
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = String(reader.result);
        setImageUrl(dataUrl);
        if (!imageAlt) setImageAlt(file.name);
      };
      reader.readAsDataURL(file);
    } catch (err) {
      setImageError(err instanceof Error ? err.message : "Invalid image file.");
    }
  };

  return (
    <div className="rounded-xl border border-input bg-background shadow-xs focus-within:ring-1 focus-within:ring-ring">
      {/* Compact Grouped Formatting Toolbar */}
      <div className="flex flex-wrap items-center gap-1 border-b border-border bg-muted/35 p-1.5">
        {/* Heading / Paragraph Block */}
        <select
          aria-label="Text block style"
          value={currentHeadingValue}
          onChange={(e) => handleHeadingSelect(e.target.value)}
          className="h-7 rounded-md border border-border bg-background px-1.5 text-[11px] font-medium text-foreground"
        >
          <option value="p">Normal</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
        </select>

        {/* Font Size */}
        <select
          aria-label="Font size"
          value={(editor.getAttributes("textStyle").fontSize as string) || ""}
          onChange={(e) => {
            if (!e.target.value) editor.chain().focus().unsetFontSize().run();
            else editor.chain().focus().setFontSize(e.target.value).run();
          }}
          className="h-7 rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground"
        >
          <option value="">Size</option>
          {FONT_SIZES.map((fs) => (
            <option key={fs.value} value={fs.value}>
              {fs.label}
            </option>
          ))}
        </select>

        <span className="mx-0.5 h-5 w-px bg-border" />

        {/* Text Formatting */}
        <ToolbarBtn
          title="Bold"
          active={editor.isActive("bold")}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Italic"
          active={editor.isActive("italic")}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Underline"
          active={editor.isActive("underline")}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
        >
          <UnderlineIcon className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Strikethrough"
          active={editor.isActive("strike")}
          onClick={() => editor.chain().focus().toggleStrike().run()}
        >
          <Strikethrough className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Superscript"
          active={editor.isActive("superscript")}
          onClick={() => editor.chain().focus().toggleSuperscript().run()}
        >
          <SuperscriptIcon className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Subscript"
          active={editor.isActive("subscript")}
          onClick={() => editor.chain().focus().toggleSubscript().run()}
        >
          <SubscriptIcon className="h-3.5 w-3.5" />
        </ToolbarBtn>

        <span className="mx-0.5 h-5 w-px bg-border" />

        {/* Colors */}
        <div className="relative">
          <ToolbarBtn
            title="Text colour"
            active={colorMenuOpen === "text"}
            onClick={() =>
              setColorMenuOpen((prev) => (prev === "text" ? null : "text"))
            }
          >
            <Palette className="h-3.5 w-3.5" />
          </ToolbarBtn>
          {colorMenuOpen === "text" && (
            <div className="absolute left-0 top-8 z-30 flex flex-wrap gap-1 rounded-lg border border-border bg-card p-2 shadow-md w-40">
              {TEXT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  title={`Text color ${c}`}
                  onClick={() => {
                    editor.chain().focus().setColor(c).run();
                    setColorMenuOpen(null);
                  }}
                  className="h-5 w-5 rounded border border-border"
                  style={{ backgroundColor: c }}
                />
              ))}
              <button
                type="button"
                onClick={() => {
                  editor.chain().focus().unsetColor().run();
                  setColorMenuOpen(null);
                }}
                className="mt-1 w-full rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-muted"
              >
                Reset Colour
              </button>
            </div>
          )}
        </div>

        <div className="relative">
          <ToolbarBtn
            title="Text highlight colour"
            active={colorMenuOpen === "highlight" || editor.isActive("highlight")}
            onClick={() =>
              setColorMenuOpen((prev) => (prev === "highlight" ? null : "highlight"))
            }
          >
            <Highlighter className="h-3.5 w-3.5" />
          </ToolbarBtn>
          {colorMenuOpen === "highlight" && (
            <div className="absolute left-0 top-8 z-30 flex flex-wrap gap-1 rounded-lg border border-border bg-card p-2 shadow-md w-40">
              {HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  title={`Highlight ${c}`}
                  onClick={() => {
                    editor.chain().focus().setBackgroundColor(c).run();
                    setColorMenuOpen(null);
                  }}
                  className="h-5 w-5 rounded border border-border"
                  style={{ backgroundColor: c }}
                />
              ))}
              <button
                type="button"
                onClick={() => {
                  editor.chain().focus().unsetBackgroundColor().run();
                  setColorMenuOpen(null);
                }}
                className="mt-1 w-full rounded border border-border px-1.5 py-0.5 text-[10px] hover:bg-muted"
              >
                Clear Highlight
              </button>
            </div>
          )}
        </div>

        <span className="mx-0.5 h-5 w-px bg-border" />

        {/* Alignment */}
        <ToolbarBtn
          title="Align Left"
          active={editor.isActive({ textAlign: "left" })}
          onClick={() => editor.chain().focus().setTextAlign("left").run()}
        >
          <AlignLeft className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Align Centre"
          active={editor.isActive({ textAlign: "center" })}
          onClick={() => editor.chain().focus().setTextAlign("center").run()}
        >
          <AlignCenter className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Align Right"
          active={editor.isActive({ textAlign: "right" })}
          onClick={() => editor.chain().focus().setTextAlign("right").run()}
        >
          <AlignRight className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Justify"
          active={editor.isActive({ textAlign: "justify" })}
          onClick={() => editor.chain().focus().setTextAlign("justify").run()}
        >
          <AlignJustify className="h-3.5 w-3.5" />
        </ToolbarBtn>

        <span className="mx-0.5 h-5 w-px bg-border" />

        {/* Lists & Indentation */}
        <ToolbarBtn
          title="Bulleted list"
          active={editor.isActive("bulletList")}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Numbered list"
          active={editor.isActive("orderedList")}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Indent"
          onClick={() => editor.chain().focus().indent().run()}
        >
          <Indent className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Outdent"
          onClick={() => editor.chain().focus().outdent().run()}
        >
          <Outdent className="h-3.5 w-3.5" />
        </ToolbarBtn>

        <span className="mx-0.5 h-5 w-px bg-border" />

        {/* Links, Images, Undo/Redo, Clear Formatting */}
        <ToolbarBtn
          title="Insert or edit hyperlink"
          active={editor.isActive("link")}
          onClick={openLinkDialog}
        >
          <Link2 className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Remove hyperlink"
          disabled={!editor.isActive("link")}
          onClick={() => editor.chain().focus().unsetLink().run()}
        >
          <Link2Off className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Insert image"
          onClick={() => {
            setImageUrl("");
            setImageAlt("");
            setImageError("");
            setImageDialogOpen(true);
          }}
        >
          <ImagePlus className="h-3.5 w-3.5" />
        </ToolbarBtn>

        <span className="mx-0.5 h-5 w-px bg-border" />

        <ToolbarBtn
          title="Undo"
          disabled={!editor.can().undo()}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <Undo2 className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Redo"
          disabled={!editor.can().redo()}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <Redo2 className="h-3.5 w-3.5" />
        </ToolbarBtn>
        <ToolbarBtn
          title="Clear formatting"
          onClick={() =>
            editor.chain().focus().unsetAllMarks().clearNodes().run()
          }
        >
          <Eraser className="h-3.5 w-3.5" />
        </ToolbarBtn>
      </div>

      {/* Comfortable Editor Writing Canvas */}
      <EditorContent editor={editor} />

      {/* Insert / Edit Hyperlink Dialog */}
      <Dialog
        open={linkDialogOpen}
        onOpenChange={setLinkDialogOpen}
        title="Insert / Edit Hyperlink"
        description="Only safe https://, http://, mailto:, or internal / links are permitted."
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setLinkDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" form="rte-link-form" size="sm">
              Apply Link
            </Button>
          </>
        }
      >
        <form id="rte-link-form" onSubmit={applyLink} className="space-y-3 text-xs">
          {linkError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
              {linkError}
            </div>
          )}
          <div>
            <Label className="text-xs">Destination URL *</Label>
            <Input
              type="url"
              value={linkUrl}
              onChange={(e) => {
                setLinkUrl(e.target.value);
                setLinkError("");
              }}
              placeholder="https://example.edu/circular"
              className="mt-1 h-9 text-xs"
              required
            />
          </div>
        </form>
      </Dialog>

      {/* Insert Image Dialog */}
      <Dialog
        open={imageDialogOpen}
        onOpenChange={setImageDialogOpen}
        title="Insert Image"
        description="Upload an image (PNG/JPG/WEBP/GIF <= 5 MB) or paste an HTTPS image URL."
        footer={
          <>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setImageDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button type="submit" form="rte-img-form" size="sm">
              Insert Image
            </Button>
          </>
        }
      >
        <form id="rte-img-form" onSubmit={applyImageUrl} className="space-y-3 text-xs">
          {imageError && (
            <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-destructive">
              {imageError}
            </div>
          )}
          <div>
            <Label className="text-xs">Upload Image File (PNG/JPG/WEBP/GIF · Max 5 MB)</Label>
            <Input
              type="file"
              accept=".png,.jpg,.jpeg,.webp,.gif"
              onChange={handleImageFileUpload}
              className="mt-1 h-9 text-xs file:mr-2 file:text-xs"
            />
          </div>
          <div>
            <Label className="text-xs">Or Image URL *</Label>
            <Input
              type="url"
              value={imageUrl}
              onChange={(e) => {
                setImageUrl(e.target.value);
                setImageError("");
              }}
              placeholder="https://..."
              className="mt-1 h-9 text-xs"
              required
            />
          </div>
          <div>
            <Label className="text-xs">Alt Description</Label>
            <Input
              value={imageAlt}
              onChange={(e) => setImageAlt(e.target.value)}
              placeholder="Schedule banner / event poster"
              className="mt-1 h-9 text-xs"
            />
          </div>
        </form>
      </Dialog>
    </div>
  );
}
