import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import mammoth from "mammoth";
import { renderAsync } from "docx-preview";
import {
  FileText,
  Search,
  Copy,
  Printer,
  Maximize,
  Minimize,
  Type,
  Download,
  ListTree,
  ChevronRight,
  ChevronLeft,
  Check,
  AlertCircle,
  RefreshCw,
  BookOpen,
  FileCode2,
  ZoomIn,
  ZoomOut,
  RotateCcw,
  MoreHorizontal,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { useToast } from "@/hooks/use-toast";
import {
  sanitizeDocumentHtml,
  parseLegacyDocBinary,
  parseRtfToHtml,
  parseOdtToHtml,
  parseEpubToChapters,
} from "@/lib/document-parsers";
import {
  prepareDocxWithMath,
  hydrateMathInContainer,
  hydrateMathInHtmlString,
  type MathPlaceholderEntry,
} from "@/lib/omml-to-mathml";

interface DocxStudioPreviewProps {
  url: string;
  fileName: string;
  fileSize?: number;
  className?: string;
  layoutMode?: "page-flow" | "contained";
}

interface HeadingItem {
  id: string;
  text: string;
  level: number;
}

function getDocExt(fileName: string): string {
  const idx = fileName.lastIndexOf(".");
  return idx > 0 ? fileName.slice(idx + 1).toLowerCase() : "docx";
}

function isZipBuffer(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 4) return false;
  const sig = new Uint8Array(buf.slice(0, 4));
  return sig[0] === 0x50 && sig[1] === 0x4b && sig[2] === 0x03 && sig[3] === 0x04;
}

function injectHeadingIds(html: string): { html: string; headings: HeadingItem[]; plainText: string } {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, "text/html");
  const foundHeadings: HeadingItem[] = [];

  doc.querySelectorAll("h1, h2, h3, h4").forEach((el, index) => {
    const id = `doc-heading-${index}`;
    el.setAttribute("id", id);
    const level = parseInt(el.tagName.replace("H", ""), 10) || 1;
    const headingText = el.textContent?.trim() || `Section ${index + 1}`;
    if (headingText) {
      foundHeadings.push({ id, text: headingText, level });
    }
  });

  doc.querySelectorAll("img").forEach((img) => {
    img.setAttribute("loading", "lazy");
    img.setAttribute("decoding", "async");
  });

  return {
    html: doc.body.innerHTML,
    headings: foundHeadings,
    plainText: doc.body.textContent?.replace(/\s+\n/g, "\n").trim() || "",
  };
}

function clearSearchMarks(root: HTMLElement) {
  const marks = root.querySelectorAll("mark[data-fileit-search]");
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    parent.replaceChild(document.createTextNode(mark.textContent || ""), mark);
    parent.normalize();
  });
}

function applySearchMarks(root: HTMLElement, query: string) {
  clearSearchMarks(root);
  const needle = query.trim().toLowerCase();
  if (!needle) return;

  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const matches: Text[] = [];
  let current: Node | null;
  while ((current = walker.nextNode())) {
    const parent = current.parentElement;
    if (!parent) continue;
    if (parent.closest("math, style, script")) continue;
    if (current.nodeValue && current.nodeValue.toLowerCase().includes(needle)) {
      matches.push(current as Text);
    }
  }

  for (const textNode of matches) {
    const raw = textNode.nodeValue || "";
    const lower = raw.toLowerCase();
    const frag = document.createDocumentFragment();
    let cursor = 0;
    let foundIdx = lower.indexOf(needle, cursor);
    while (foundIdx !== -1) {
      if (foundIdx > cursor) {
        frag.appendChild(document.createTextNode(raw.slice(cursor, foundIdx)));
      }
      const mark = document.createElement("mark");
      mark.setAttribute("data-fileit-search", "1");
      mark.className = "bg-amber-300 text-black px-0.5 rounded font-semibold";
      mark.textContent = raw.slice(foundIdx, foundIdx + needle.length);
      frag.appendChild(mark);
      cursor = foundIdx + needle.length;
      foundIdx = lower.indexOf(needle, cursor);
    }
    if (cursor < raw.length) {
      frag.appendChild(document.createTextNode(raw.slice(cursor)));
    }
    textNode.parentNode?.replaceChild(frag, textNode);
  }
}

export function DocxStudioPreview({
  url,
  fileName,
  className = "",
  layoutMode = "contained",
}: DocxStudioPreviewProps) {
  const { toast } = useToast();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const scrollPortRef = useRef<HTMLDivElement | null>(null);
  const pageHostRef = useRef<HTMLDivElement | null>(null);
  const pageStyleHostRef = useRef<HTMLDivElement | null>(null);
  const readerRef = useRef<HTMLElement | null>(null);
  const objectUrlsRef = useRef<string[]>([]);
  const isPageFlow = layoutMode === "page-flow";

  // Cached buffers so toggling between Page Layout and Clean Reader is instantaneous
  const rawBufferRef = useRef<ArrayBuffer | null>(null);
  const preparedDocxRef = useRef<{ buffer: ArrayBuffer; mathMap: Map<string, MathPlaceholderEntry>; equationCount: number } | null>(null);
  const mammothHtmlCacheRef = useRef<string | null>(null);

  const ext = useMemo(() => getDocExt(fileName), [fileName]);
  const [isDocxCapable, setIsDocxCapable] = useState(ext === "docx" || ext === "doc");
  const [viewMode, setViewMode] = useState<"page" | "reader">(ext === "docx" ? "page" : "reader");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [formatLabel, setFormatLabel] = useState<string>(ext.toUpperCase() || "DOCX");
  const [equationCount, setEquationCount] = useState<number>(0);
  const [htmlContent, setHtmlContent] = useState("");
  const [rawText, setRawText] = useState("");
  const [headings, setHeadings] = useState<HeadingItem[]>([]);
  const [chapters, setChapters] = useState<{ title: string; html: string }[]>([]);
  const [activeChapterIdx, setActiveChapterIdx] = useState(0);
  const [showOutline, setShowOutline] = useState(false);
  const [showMobileOutline, setShowMobileOutline] = useState(false);
  const [showMobileSearch, setShowMobileSearch] = useState(false);
  const [showMobileMore, setShowMobileMore] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [pageNaturalSize, setPageNaturalSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [pageOverflowsX, setPageOverflowsX] = useState(false);
  const [pageRenderVersion, setPageRenderVersion] = useState(0);

  // Reader & Zoom customization
  const [zoom, setZoom] = useState<number>(100);
  const [fontSize, setFontSize] = useState<"sm" | "md" | "lg">("md");
  const [fontFamily, setFontFamily] = useState<"sans" | "serif" | "mono">("sans");
  const [searchTerm, setSearchTerm] = useState("");
  const [copied, setCopied] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  const revokeAllObjectUrls = useCallback(() => {
    for (const objUrl of objectUrlsRef.current) {
      try {
        URL.revokeObjectURL(objUrl);
      } catch (err) {
        console.warn("ObjectURL revoke warning:", err);
      }
    }
    objectUrlsRef.current = [];
  }, []);

  const renderMammothReader = useCallback(
    async (prepared: { buffer: ArrayBuffer; mathMap: Map<string, MathPlaceholderEntry> }) => {
      if (mammothHtmlCacheRef.current !== null) {
        const processed = injectHeadingIds(mammothHtmlCacheRef.current);
        setHtmlContent(processed.html);
        setHeadings(processed.headings);
        setRawText(processed.plainText);
        return;
      }

      const result = await mammoth.convertToHtml(
        { arrayBuffer: prepared.buffer.slice(0) },
        {
          convertImage: mammoth.images.imgElement((image) =>
            image.read("arrayBuffer").then((imgBuf) => {
              const blob = new Blob([imgBuf], { type: image.contentType || "image/png" });
              const objUrl = URL.createObjectURL(blob);
              objectUrlsRef.current.push(objUrl);
              return { src: objUrl };
            }),
          ),
        },
      );
      const sanitized = sanitizeDocumentHtml(result.value);
      const withMath = hydrateMathInHtmlString(sanitized, prepared.mathMap);
      mammothHtmlCacheRef.current = withMath;
      const processed = injectHeadingIds(withMath);
      setHtmlContent(processed.html);
      setHeadings(processed.headings);
      setRawText(processed.plainText);
    },
    [],
  );

  // Fetch & parse source document once per URL
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    revokeAllObjectUrls();
    rawBufferRef.current = null;
    preparedDocxRef.current = null;
    mammothHtmlCacheRef.current = null;

    async function loadDocument() {
      setLoading(true);
      setError(null);
      setWarning(null);
      setChapters([]);
      setActiveChapterIdx(0);
      setEquationCount(0);
      setHtmlContent("");
      setRawText("");
      setHeadings([]);

      try {
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) {
          throw new Error(
            `Failed to fetch document (HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""})`,
          );
        }
        const arrayBuffer = await response.arrayBuffer();
        if (cancelled) return;
        rawBufferRef.current = arrayBuffer;

        if (ext === "rtf") {
          setIsDocxCapable(false);
          setViewMode("reader");
          const text = new TextDecoder("utf-8", { fatal: false }).decode(arrayBuffer);
          const parsed = parseRtfToHtml(text);
          const processed = injectHeadingIds(parsed.html);
          setFormatLabel("RTF");
          setHtmlContent(processed.html);
          setHeadings(processed.headings);
          setRawText(parsed.rawText || processed.plainText);
        } else if (ext === "odt") {
          setIsDocxCapable(false);
          setViewMode("reader");
          const parsed = await parseOdtToHtml(arrayBuffer);
          if (cancelled) {
            parsed.objectUrls.forEach((u) => URL.revokeObjectURL(u));
            return;
          }
          objectUrlsRef.current.push(...parsed.objectUrls);
          const processed = injectHeadingIds(parsed.html);
          setFormatLabel("ODT");
          setHtmlContent(processed.html);
          setHeadings(processed.headings);
          setRawText(parsed.rawText || processed.plainText);
        } else if (ext === "epub") {
          setIsDocxCapable(false);
          setViewMode("reader");
          const parsed = await parseEpubToChapters(arrayBuffer);
          if (cancelled) {
            parsed.objectUrls.forEach((u) => URL.revokeObjectURL(u));
            return;
          }
          objectUrlsRef.current.push(...parsed.objectUrls);
          const nextChapters = parsed.chapters || [];
          const processed = injectHeadingIds(nextChapters[0]?.html || parsed.html);
          setFormatLabel("EPUB");
          setChapters(nextChapters);
          setHtmlContent(processed.html);
          setHeadings(processed.headings);
          setRawText(parsed.rawText || processed.plainText);
        } else if (ext === "doc" && !isZipBuffer(arrayBuffer)) {
          setIsDocxCapable(false);
          setViewMode("reader");
          const parsed = parseLegacyDocBinary(arrayBuffer);
          const processed = injectHeadingIds(parsed.html);
          setFormatLabel("DOC");
          setWarning(parsed.warning || null);
          setHtmlContent(processed.html);
          setHeadings(processed.headings);
          setRawText(parsed.rawText || processed.plainText);
        } else {
          // DOCX (or ZIP-based DOC): single-pass OMML/MathML extraction
          const prepared = await prepareDocxWithMath(arrayBuffer);
          if (cancelled) return;
          preparedDocxRef.current = prepared;
          setIsDocxCapable(true);
          setFormatLabel("DOCX");
          setEquationCount(prepared.equationCount);
          setViewMode("page");
        }
      } catch (err: any) {
        if (err?.name === "AbortError") return;
        if (!cancelled) {
          setError(err?.message || "Could not parse this document in the browser.");
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    }

    loadDocument();
    return () => {
      cancelled = true;
      controller.abort();
      revokeAllObjectUrls();
    };
  }, [url, ext, retryToken, revokeAllObjectUrls]);

  // Render Faithful Page Mode or Clean Reader Mode for DOCX
  useEffect(() => {
    if (loading || error || !isDocxCapable || !preparedDocxRef.current) return;
    let cancelled = false;
    const prepared = preparedDocxRef.current;

    async function renderCurrentMode() {
      if (viewMode === "page") {
        const host = pageHostRef.current;
        const styleHost = pageStyleHostRef.current;
        if (!host) return;
        host.innerHTML = "";
        if (styleHost) styleHost.innerHTML = "";

        try {
          await renderAsync(prepared.buffer.slice(0), host, styleHost || undefined, {
            className: "docx",
            inWrapper: true,
            ignoreWidth: false,
            ignoreHeight: false,
            ignoreFonts: false,
            breakPages: true,
            ignoreLastRenderedPageBreak: true,
            experimental: false,
            trimXmlDeclaration: true,
            useBase64URL: false, // Fast Object URLs instead of giant base64 strings
            renderHeaders: true,
            renderFooters: true,
            renderFootnotes: true,
            renderEndnotes: true,
          });
          if (cancelled) return;

          // Inject crisp native MathML <math> nodes in place of equation tokens
          hydrateMathInContainer(host, prepared.mathMap);

          // Collect outline headings and plain text stats from faithful DOM
          const foundHeadings: HeadingItem[] = [];
          host.querySelectorAll("h1, h2, h3, h4, p[class*='heading'], p[class*='Heading']").forEach((el, index) => {
            const text = el.textContent?.trim() || "";
            if (!text || text.length > 140) return;
            const id = `doc-page-heading-${index}`;
            el.setAttribute("id", id);
            const tag = el.tagName.toUpperCase();
            const level = tag.startsWith("H")
              ? parseInt(tag.slice(1), 10) || 1
              : el.className.includes("2")
                ? 2
                : el.className.includes("3")
                  ? 3
                  : 1;
            foundHeadings.push({ id, text, level });
          });

          setHeadings(foundHeadings);
          setRawText(host.textContent?.replace(/\s+\n/g, "\n").trim() || "");
          setPageRenderVersion((v) => v + 1);
        } catch (err) {
          console.warn("Faithful page layout failed, falling back to clean reader:", err);
          if (!cancelled) {
            setWarning("Switched to Clean Reader view because this document uses unsupported page layout directives.");
            setViewMode("reader");
          }
        }
      } else {
        try {
          await renderMammothReader(prepared);
        } catch (err: any) {
          if (!cancelled) {
            setError(err?.message || "Could not render document in Clean Reader mode.");
          }
        }
      }
    }

    renderCurrentMode();
    return () => {
      cancelled = true;
    };
  }, [viewMode, loading, error, isDocxCapable, renderMammothReader]);

  // Apply search highlighting cleanly without re-parsing the document
  useEffect(() => {
    if (viewMode === "page" && isDocxCapable && pageHostRef.current) {
      applySearchMarks(pageHostRef.current, searchTerm);
    } else if (viewMode === "reader" && readerRef.current && htmlContent) {
      applySearchMarks(readerRef.current, searchTerm);
    }
  }, [searchTerm, htmlContent, viewMode, isDocxCapable, pageRenderVersion]);

  // Measure faithful page natural dimensions for clip-free horizontal scroll & accurate zoom spacers
  useEffect(() => {
    if (viewMode !== "page" || !isDocxCapable || loading || error) {
      setPageOverflowsX(false);
      return;
    }

    const host = pageHostRef.current;
    const port = scrollPortRef.current;
    if (!host) return;

    const measure = () => {
      const wrapper = host.querySelector<HTMLElement>(".docx-wrapper");
      const target = wrapper || host;
      const w = Math.ceil(target.scrollWidth);
      const h = Math.ceil(target.scrollHeight);
      if (w > 0 && h > 0) {
        setPageNaturalSize((prev) => (prev.width === w && prev.height === h ? prev : { width: w, height: h }));
      }
      if (port) {
        const scaledW = w * (zoom / 100);
        setPageOverflowsX(scaledW > port.clientWidth + 8);
      }
    };

    measure();
    const rafId = requestAnimationFrame(measure);
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    if (ro) {
      ro.observe(host);
      if (port) ro.observe(port);
    }
    window.addEventListener("resize", measure);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [viewMode, isDocxCapable, loading, error, pageRenderVersion, zoom]);

  // Update HTML when switching EPUB chapters
  useEffect(() => {
    if (chapters.length === 0) return;
    const ch = chapters[activeChapterIdx];
    if (!ch) return;
    const processed = injectHeadingIds(ch.html);
    setHtmlContent(processed.html);
    setHeadings(processed.headings);
    contentRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }, [activeChapterIdx, chapters]);

  const stats = useMemo(() => {
    if (!rawText) return { words: 0, characters: 0, readTimeMinutes: 1 };
    const words = rawText.trim().split(/\s+/).filter(Boolean).length;
    const characters = rawText.length;
    const readTimeMinutes = Math.max(1, Math.ceil(words / 200));
    return { words, characters, readTimeMinutes };
  }, [rawText]);

  const handleCopyText = async () => {
    if (!rawText) return;
    try {
      await navigator.clipboard.writeText(rawText);
      setCopied(true);
      toast({
        title: "Text Copied",
        description: `Copied ${stats.words.toLocaleString()} words.`,
      });
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast({ variant: "destructive", title: "Copy failed", description: "Clipboard permission denied." });
    }
  };

  // Safe DOM-based printing via hidden iframe (no window.open / document.write)
  const handlePrint = () => {
    const sourceNode = viewMode === "page" ? pageHostRef.current : readerRef.current;
    if (!sourceNode) return;

    const iframe = document.createElement("iframe");
    iframe.setAttribute("aria-hidden", "true");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.style.visibility = "hidden";
    document.body.appendChild(iframe);

    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc) {
      iframe.remove();
      return;
    }

    doc.title = fileName;

    const styleEl = doc.createElement("style");
    styleEl.textContent = `
      body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #111; margin: 0; padding: 24px; line-height: 1.5; }
      section.docx { box-shadow: none !important; margin: 0 auto 24px auto !important; page-break-after: always; }
      section.docx:last-child { page-break-after: auto; }
      table { border-collapse: collapse; width: 100%; }
      th, td { border: 1px solid #cbd5e1; padding: 6px; text-align: left; }
      img { max-width: 100%; height: auto; }
      math { font-family: "Cambria Math", "STIX Two Math", "Latin Modern Math", Georgia, serif; }
      .fileit-math-display { display: flex; justify-content: center; margin: 12px 0; }
    `;
    doc.head.appendChild(styleEl);

    // Clone any docx-preview generated stylesheets
    if (viewMode === "page" && pageStyleHostRef.current) {
      pageStyleHostRef.current.querySelectorAll("style").forEach((s) => {
        const clonedStyle = doc.createElement("style");
        clonedStyle.textContent = s.textContent || "";
        doc.head.appendChild(clonedStyle);
      });
    }

    const clonedBodyContent = sourceNode.cloneNode(true) as HTMLElement;
    // Strip transient search highlight marks before printing
    clearSearchMarks(clonedBodyContent);
    doc.body.appendChild(clonedBodyContent);

    const cleanup = () => {
      iframe.remove();
    };
    const win = iframe.contentWindow;
    if (!win) {
      cleanup();
      return;
    }
    win.addEventListener("afterprint", cleanup, { once: true });
    setTimeout(() => {
      win.focus();
      win.print();
      setTimeout(cleanup, 1500);
    }, 180);
  };

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen().catch((err) => {
        console.warn("Fullscreen request failed:", err);
      });
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch((err) => {
        console.warn("Fullscreen exit failed:", err);
      });
      setIsFullscreen(false);
    }
  };

  const scrollToHeading = (id: string) => {
    const scope = viewMode === "page" ? pageHostRef.current : readerRef.current;
    const el = scope?.querySelector(`#${CSS.escape(id)}`);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
    setShowMobileOutline(false);
  };

  const fontClass =
    fontFamily === "serif" ? "font-serif" : fontFamily === "mono" ? "font-mono" : "font-sans";
  const sizeClass =
    fontSize === "sm" ? "text-xs leading-relaxed" : fontSize === "lg" ? "text-base leading-loose" : "text-sm leading-relaxed";

  const hasContent = viewMode === "page" ? isDocxCapable && !loading && !error : Boolean(htmlContent);
  const scale = zoom / 100;
  const scaledWidth = pageNaturalSize.width > 0 ? Math.ceil(pageNaturalSize.width * scale) : undefined;
  const scaledHeight = pageNaturalSize.height > 0 ? Math.ceil(pageNaturalSize.height * scale) : undefined;

  return (
    <div
      ref={containerRef}
      className={`bg-card rounded-2xl border border-border overflow-x-clip flex flex-col w-full ${
        isPageFlow ? "" : "h-full min-h-0"
      } ${className}`}
    >
      {/* Top Toolbar: slim single row on mobile, full studio row on desktop */}
      <div className="px-3 sm:px-4 py-2 sm:py-2.5 border-b border-border bg-secondary/30">
        {/* Desktop Toolbar */}
        <div className="hidden sm:flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              {ext === "epub" ? <BookOpen className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
            </div>
            <div className="min-w-0">
              <p className="text-xs font-semibold text-foreground truncate max-w-[200px] lg:max-w-xs" title={fileName}>
                {fileName}
              </p>
              <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground font-mono tabular-nums whitespace-nowrap">
                <span>{formatLabel}</span>
                {!loading && !error && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{stats.words.toLocaleString()} words</span>
                    {equationCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-primary font-medium">{equationCount} eq</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>~{stats.readTimeMinutes}m</span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {isDocxCapable && (
              <div className="flex items-center bg-background border border-border rounded-lg p-0.5" role="group" aria-label="Word view mode">
                <button
                  type="button"
                  onClick={() => setViewMode("page")}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                    viewMode === "page"
                      ? "bg-primary/10 text-primary"
                      : "text-muted-foreground hover:text-foreground hover:bg-secondary"
                  }`}
                >
                  Page
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode("reader")}
                  className={`px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap flex items-center gap-1 ${
                    viewMode === "reader"
                      ? "bg-primary/10 text-primary"
                      : "text-muted-foreground hover:text-foreground hover:bg-secondary"
                  }`}
                >
                  <FileCode2 className="w-3 h-3" />
                  Reader
                </button>
              </div>
            )}

            <div className="relative w-32 lg:w-44">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                placeholder="Search..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="h-8 pl-8 pr-7 text-xs rounded-lg"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm("")}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {headings.length > 0 && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setShowOutline((o) => !o)}
                className={`h-8 px-2.5 text-xs font-medium rounded-lg gap-1.5 whitespace-nowrap ${
                  showOutline ? "bg-primary/10 text-primary border-primary/30" : ""
                }`}
              >
                <ListTree className="w-3.5 h-3.5" />
                <span className="hidden lg:inline">Outline</span>
              </Button>
            )}

            {viewMode === "page" && isDocxCapable ? (
              <div className="flex items-center bg-background border border-border rounded-lg p-0.5 font-mono tabular-nums">
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.max(50, z - 15))}
                  className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary rounded transition-colors"
                  title="Zoom out"
                  aria-label="Zoom out"
                >
                  <ZoomOut className="w-3.5 h-3.5" />
                </button>
                <span className="px-1.5 text-[11px] font-medium text-foreground min-w-[38px] text-center">
                  {zoom}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoom((z) => Math.min(160, z + 15))}
                  className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary rounded transition-colors"
                  title="Zoom in"
                  aria-label="Zoom in"
                >
                  <ZoomIn className="w-3.5 h-3.5" />
                </button>
                {zoom !== 100 && (
                  <button
                    type="button"
                    onClick={() => setZoom(100)}
                    className="p-1 text-muted-foreground hover:text-foreground hover:bg-secondary rounded transition-colors"
                    title="Reset zoom"
                    aria-label="Reset zoom"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                )}
              </div>
            ) : (
              <div className="flex items-center bg-background border border-border rounded-lg p-0.5">
                <button
                  type="button"
                  onClick={() => setFontFamily(fontFamily === "sans" ? "serif" : fontFamily === "serif" ? "mono" : "sans")}
                  className="px-2 py-1 text-[10px] font-semibold rounded text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                  title="Change Font Family"
                >
                  {fontFamily.toUpperCase()}
                </button>
                <div className="w-px h-3 bg-border" />
                <button
                  type="button"
                  onClick={() => setFontSize(fontSize === "sm" ? "md" : fontSize === "md" ? "lg" : "sm")}
                  className="px-2 py-1 text-[10px] font-semibold rounded text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
                  title="Change Font Size"
                >
                  <Type className="w-3 h-3 inline mr-0.5" />
                  {fontSize.toUpperCase()}
                </button>
              </div>
            )}

            <Button
              size="sm"
              variant="outline"
              onClick={handleCopyText}
              disabled={!rawText}
              className="h-8 px-2.5 text-xs font-medium rounded-lg gap-1.5 whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
              <span className="hidden lg:inline">{copied ? "Copied" : "Copy"}</span>
            </Button>

            <Button
              size="icon"
              variant="outline"
              onClick={handlePrint}
              disabled={!hasContent}
              className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground"
              title="Print Document"
              aria-label="Print Document"
            >
              <Printer className="w-3.5 h-3.5" />
            </Button>

            <Button
              size="icon"
              variant="ghost"
              onClick={toggleFullscreen}
              className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground"
              title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
              aria-label={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
            >
              {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
            </Button>
          </div>
        </div>

        {/* Mobile Compact Single-Row Toolbar */}
        <div className="flex sm:hidden items-center justify-between gap-2">
          {isDocxCapable ? (
            <div className="flex items-center bg-background border border-border rounded-lg p-0.5 shrink-0" role="group" aria-label="Word view mode">
              <button
                type="button"
                onClick={() => setViewMode("page")}
                className={`px-2.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  viewMode === "page"
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground"
                }`}
              >
                Page
              </button>
              <button
                type="button"
                onClick={() => setViewMode("reader")}
                className={`px-2.5 min-h-[34px] text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  viewMode === "reader"
                    ? "bg-primary/10 text-primary"
                    : "text-muted-foreground"
                }`}
              >
                Reader
              </button>
            </div>
          ) : (
            <div className="min-w-0 flex items-center gap-2">
              <FileText className="w-4 h-4 text-primary shrink-0" />
              <span className="text-xs font-semibold text-foreground truncate">{formatLabel}</span>
            </div>
          )}

          {viewMode === "page" && isDocxCapable ? (
            <div className="flex items-center bg-background border border-border rounded-lg p-0.5 font-mono tabular-nums shrink-0">
              <button
                type="button"
                onClick={() => setZoom((z) => Math.max(50, z - 15))}
                className="w-8 h-8 flex items-center justify-center text-muted-foreground active:bg-secondary rounded"
                aria-label="Zoom out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setZoom(100)}
                className="px-1 text-[11px] font-medium text-foreground min-w-[38px] text-center"
                title="Reset zoom"
              >
                {zoom}%
              </button>
              <button
                type="button"
                onClick={() => setZoom((z) => Math.min(160, z + 15))}
                className="w-8 h-8 flex items-center justify-center text-muted-foreground active:bg-secondary rounded"
                aria-label="Zoom in"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center bg-background border border-border rounded-lg p-0.5 shrink-0">
              <button
                type="button"
                onClick={() => setFontFamily(fontFamily === "sans" ? "serif" : fontFamily === "serif" ? "mono" : "sans")}
                className="px-2 h-8 text-[11px] font-semibold rounded text-muted-foreground"
                aria-label="Change font family"
              >
                {fontFamily.toUpperCase()}
              </button>
              <div className="w-px h-4 bg-border" />
              <button
                type="button"
                onClick={() => setFontSize(fontSize === "sm" ? "md" : fontSize === "md" ? "lg" : "sm")}
                className="px-2 h-8 text-[11px] font-semibold rounded text-muted-foreground"
                aria-label="Change font size"
              >
                {fontSize.toUpperCase()}
              </button>
            </div>
          )}

          <div className="flex items-center gap-0.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowMobileSearch((s) => !s)}
              aria-label="Search document"
              className={`w-10 h-10 rounded-lg flex items-center justify-center transition-colors ${
                showMobileSearch || searchTerm
                  ? "bg-primary/10 text-primary"
                  : "text-muted-foreground hover:text-foreground hover:bg-secondary"
              }`}
            >
              <Search className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setShowMobileMore(true)}
              aria-label="More document options"
              className="w-10 h-10 rounded-lg flex items-center justify-center text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors"
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Mobile Expandable Search Strip */}
        {showMobileSearch && (
          <div className="sm:hidden pt-2 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                autoFocus
                placeholder="Find text in document..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="h-10 pl-9 pr-9 text-sm rounded-xl bg-background"
              />
              {searchTerm && (
                <button
                  type="button"
                  onClick={() => setSearchTerm("")}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-6 h-6 flex items-center justify-center text-muted-foreground"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setSearchTerm("");
                setShowMobileSearch(false);
              }}
              className="h-10 px-3 text-xs shrink-0"
            >
              Done
            </Button>
          </div>
        )}
      </div>

      {/* Quiet Mobile Horizontal-Scroll Hint for Full-Page Mode */}
      {!loading && !error && viewMode === "page" && isDocxCapable && pageOverflowsX && (
        <div className="sm:hidden px-3 py-1.5 border-b border-border/70 bg-muted/30 flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span className="truncate">Swipe sideways for full page</span>
          <button
            type="button"
            onClick={() => setViewMode("reader")}
            className="text-primary font-medium whitespace-nowrap shrink-0 hover:underline"
          >
            Fit with Reader
          </button>
        </div>
      )}

      {/* EPUB Chapter Navigation */}
      {chapters.length > 1 && (
        <div className="px-3 sm:px-4 py-2 border-b border-border bg-secondary/20 flex items-center justify-between gap-2 text-xs">
          <Button
            size="sm"
            variant="ghost"
            disabled={activeChapterIdx <= 0}
            onClick={() => setActiveChapterIdx((i) => Math.max(0, i - 1))}
            className="h-8 px-2 gap-1 text-xs"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            Previous
          </Button>
          <span className="truncate font-medium text-foreground font-mono tabular-nums">
            {activeChapterIdx + 1}/{chapters.length} · {chapters[activeChapterIdx]?.title}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={activeChapterIdx >= chapters.length - 1}
            onClick={() => setActiveChapterIdx((i) => Math.min(chapters.length - 1, i + 1))}
            className="h-8 px-2 gap-1 text-xs"
          >
            Next
            <ChevronRight className="w-3.5 h-3.5" />
          </Button>
        </div>
      )}

      {/* Format / Fallback Notice */}
      {warning && !loading && !error && (
        <div className="px-3 sm:px-4 py-2 border-b border-border bg-amber-500/10 text-amber-800 dark:text-amber-300 text-xs flex items-center gap-2">
          <AlertCircle className="w-3.5 h-3.5 shrink-0" />
          <span>{warning}</span>
        </div>
      )}

      {/* Document Stage */}
      <div
        className={`relative flex bg-muted/40 min-h-[380px] ${
          isPageFlow ? "overflow-x-clip" : "flex-1 min-h-0 max-h-[75vh] overflow-hidden"
        }`}
      >
        {showOutline && headings.length > 0 && (
          <aside className="w-60 border-r border-border bg-card p-3 overflow-y-auto space-y-1 shrink-0 hidden md:block">
            <h4 className="text-xs font-semibold text-foreground px-2 pb-1">Sections</h4>
            {headings.map((h) => (
              <button
                key={h.id}
                type="button"
                onClick={() => scrollToHeading(h.id)}
                className={`w-full text-left text-xs py-1.5 px-2 rounded-md hover:bg-secondary transition-colors text-muted-foreground hover:text-foreground truncate flex items-center gap-1.5 ${
                  h.level === 1 ? "font-semibold text-foreground" : h.level === 2 ? "pl-4" : "pl-6"
                }`}
                title={h.text}
              >
                <ChevronRight className="w-3 h-3 shrink-0 opacity-50" />
                <span className="truncate">{h.text}</span>
              </button>
            ))}
          </aside>
        )}

        <div
          ref={contentRef}
          className={`flex-1 min-w-0 ${
            isPageFlow ? "" : "overflow-y-auto"
          } ${viewMode === "page" && isDocxCapable ? "overflow-x-hidden" : "p-3 sm:p-6 flex justify-center"}`}
        >
          {loading ? (
            <div className="w-full flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground px-4 text-center">
              <RefreshCw className="w-7 h-7 animate-spin text-primary" />
              <p className="text-xs font-medium">Rendering {ext.toUpperCase()} document and equations...</p>
            </div>
          ) : error ? (
            <div className="w-full flex flex-col items-center justify-center py-16 px-4 gap-3 text-center max-w-md mx-auto">
              <div className="w-12 h-12 rounded-xl bg-destructive/10 text-destructive flex items-center justify-center">
                <AlertCircle className="w-6 h-6" />
              </div>
              <p className="text-sm font-semibold text-foreground">Preview Failed</p>
              <p className="text-xs text-muted-foreground">{error}</p>
              <div className="flex items-center gap-2 pt-2">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setRetryToken((t) => t + 1)}
                  className="rounded-lg gap-1.5"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  Retry Preview
                </Button>
                <Button size="sm" asChild className="rounded-lg">
                  <a href={url} download={fileName}>
                    <Download className="w-3.5 h-3.5 mr-1.5" />
                    Download
                  </a>
                </Button>
              </div>
            </div>
          ) : viewMode === "page" && isDocxCapable ? (
            <div
              ref={scrollPortRef}
              className="fileit-docx-scroll-port w-full overflow-x-auto"
            >
              <div ref={pageStyleHostRef} className="hidden" />
              {/* Spacer matches the exact scaled dimensions so zoom never leaves empty gaps or clips the left edge */}
              <div
                style={
                  zoom !== 100 && scaledWidth && scaledHeight
                    ? {
                        width: `${scaledWidth}px`,
                        height: `${scaledHeight}px`,
                        margin: "0 auto",
                        position: "relative",
                        overflow: "hidden",
                      }
                    : {
                        width: "max-content",
                        minWidth: "100%",
                        margin: "0 auto",
                      }
                }
              >
                <div
                  className="fileit-docx-stage"
                  style={
                    zoom !== 100
                      ? {
                          transform: `scale(${scale})`,
                          transformOrigin: "top left",
                          width: pageNaturalSize.width > 0 ? `${pageNaturalSize.width}px` : "max-content",
                        }
                      : undefined
                  }
                >
                  <div ref={pageHostRef} />
                </div>
              </div>
            </div>
          ) : (
            <article
              ref={readerRef}
              className={`w-full max-w-3xl bg-card border border-border rounded-xl p-4 sm:p-8 lg:p-10 transition-all overflow-x-auto ${fontClass} ${sizeClass} text-foreground space-y-4 prose dark:prose-invert prose-headings:font-semibold prose-headings:text-foreground prose-a:text-primary prose-table:border-collapse prose-th:border prose-th:border-border prose-th:bg-secondary prose-th:p-2 prose-td:border prose-td:border-border prose-td:p-2 prose-img:rounded-lg prose-img:mx-auto prose-img:max-w-full prose-img:h-auto`}
              dangerouslySetInnerHTML={{ __html: htmlContent }}
            />
          )}
        </div>
      </div>

      {/* Footer Metadata Bar */}
      <div className="px-3 sm:px-4 py-2 border-t border-border bg-secondary/20 flex items-center justify-between gap-2 text-[11px] text-muted-foreground font-mono tabular-nums">
        <span className="truncate">
          {formatLabel} · {viewMode === "page" && isDocxCapable ? "Full page" : "Reader"}
          {!loading && !error && (
            <>
              <span className="hidden sm:inline"> · {stats.words.toLocaleString()} words</span>
              {equationCount > 0 && <span className="text-primary font-medium"> · {equationCount} eq</span>}
            </>
          )}
        </span>
        <a
          href={url}
          download={fileName}
          className="flex items-center gap-1 text-primary font-sans font-medium hover:underline whitespace-nowrap shrink-0"
        >
          <Download className="w-3 h-3" />
          Download Original
        </a>
      </div>

      {/* Mobile More Options Bottom Sheet */}
      <Drawer open={showMobileMore} onOpenChange={setShowMobileMore}>
        <DrawerContent className="rounded-t-3xl pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <DrawerHeader className="text-left pb-2 border-b border-border/70">
            <DrawerTitle className="text-sm font-semibold truncate">{fileName}</DrawerTitle>
            <p className="text-xs text-muted-foreground font-mono tabular-nums">
              {formatLabel}
              {!loading && !error && ` · ${stats.words.toLocaleString()} words`}
              {equationCount > 0 && ` · ${equationCount} eq`}
            </p>
          </DrawerHeader>
          <div className="p-2 flex flex-col">
            {headings.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setShowMobileMore(false);
                  setTimeout(() => setShowMobileOutline(true), 120);
                }}
                className="min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
              >
                <ListTree className="w-4 h-4 text-muted-foreground" />
                <span>Document Outline ({headings.length})</span>
              </button>
            )}
            <button
              type="button"
              disabled={!rawText}
              onClick={() => {
                handleCopyText();
                setShowMobileMore(false);
              }}
              className="min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary disabled:opacity-40"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
              <span>{copied ? "Text Copied" : "Copy All Text"}</span>
            </button>
            <button
              type="button"
              disabled={!hasContent}
              onClick={() => {
                setShowMobileMore(false);
                setTimeout(handlePrint, 150);
              }}
              className="min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary disabled:opacity-40"
            >
              <Printer className="w-4 h-4 text-muted-foreground" />
              <span>Print Document</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowMobileMore(false);
                toggleFullscreen();
              }}
              className="min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
            >
              {isFullscreen ? <Minimize className="w-4 h-4 text-muted-foreground" /> : <Maximize className="w-4 h-4 text-muted-foreground" />}
              <span>{isFullscreen ? "Exit Fullscreen" : "Browser Fullscreen"}</span>
            </button>
            <a
              href={url}
              download={fileName}
              onClick={() => setShowMobileMore(false)}
              className="min-h-[48px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
            >
              <Download className="w-4 h-4 text-muted-foreground" />
              <span>Download Original</span>
            </a>
          </div>
        </DrawerContent>
      </Drawer>

      {/* Mobile Document Outline Bottom Sheet */}
      <Drawer open={showMobileOutline} onOpenChange={setShowMobileOutline}>
        <DrawerContent className="rounded-t-3xl max-h-[75vh] pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <DrawerHeader className="text-left pb-2 border-b border-border/70">
            <DrawerTitle className="text-sm font-semibold">Sections</DrawerTitle>
          </DrawerHeader>
          <div className="p-2 overflow-y-auto">
            {headings.map((h) => (
              <button
                key={h.id}
                type="button"
                onClick={() => scrollToHeading(h.id)}
                className={`w-full min-h-[44px] text-left text-sm px-3 rounded-xl hover:bg-secondary active:bg-secondary transition-colors text-muted-foreground hover:text-foreground flex items-center gap-2 ${
                  h.level === 1 ? "font-semibold text-foreground" : h.level === 2 ? "pl-6" : "pl-9"
                }`}
              >
                <ChevronRight className="w-3.5 h-3.5 shrink-0 opacity-50" />
                <span className="truncate">{h.text}</span>
              </button>
            ))}
          </div>
        </DrawerContent>
      </Drawer>
    </div>
  );
}
