import React, { useState, useEffect, useCallback, useRef } from "react";
import {
  X,
  Download,
  Share2,
  FileText,
  Music,
  Video as VideoIcon,
  Image as ImageIcon,
  FileSpreadsheet,
  FileCode,
  FileArchive,
  ExternalLink,
  Printer,
  Moon,
  Sun,
  Keyboard,
  Columns,
  Search,
  ArrowLeftRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useToast } from "@/hooks/use-toast";
import { inspectFileType } from "@/lib/file-type-helpers";
import { formatBytes } from "@/lib/utils";
import { useDynamicBubble } from "@/components/dynamic-bubble-context";
import { ExportShareModal } from "@/components/export-share-modal";
import { UniversalFilePreview, mapToMinimizedFileType } from "@/components/universal-file-preview";
import { getFileUrl } from "@/lib/storage";
import { useListFiles } from "@workspace/api-client-react";
import { useIsMobile } from "@/hooks/use-mobile";

interface FullscreenPreviewModalProps {
  isOpen: boolean;
  onClose: () => void;
  fileName: string;
  mimeType?: string;
  size?: number;
  fileSize?: number;
  url: string;
  downloadUrl?: string;
  children?: React.ReactNode;
}

export function FullscreenPreviewModal({
  isOpen,
  onClose,
  fileName,
  mimeType = "",
  size,
  fileSize,
  url,
  downloadUrl,
  children,
}: FullscreenPreviewModalProps) {
  const { toast } = useToast();
  const isMobile = useIsMobile();
  const { splitScreenFile, setSplitScreenFile, addRecentFile, recentFiles } = useDynamicBubble();
  const { data: vaultFiles } = useListFiles();
  const [showKeyboardHelp, setShowKeyboardHelp] = useState(false);
  const [isNightMode, setIsNightMode] = useState(false);
  const [isExportShareOpen, setIsExportShareOpen] = useState(false);
  const [activeMobilePane, setActiveMobilePane] = useState<"primary" | "split">("primary");

  // Adjustable Dual-Pane Split Screen States (desktop/tablet)
  const [splitRatio, setSplitRatio] = useState<number>(50);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [isSplitPickerOpen, setIsSplitPickerOpen] = useState(false);
  const [splitSearchQuery, setSplitSearchQuery] = useState("");
  const splitContainerRef = useRef<HTMLDivElement | null>(null);

  const effectiveSize = size ?? fileSize;
  const effectiveDownloadUrl = downloadUrl ?? url;
  const meta = inspectFileType(fileName, mimeType);

  useEffect(() => {
    if (isOpen && fileName) {
      addRecentFile({
        id: fileName + "_" + (effectiveSize || 0),
        name: fileName,
        type: mapToMinimizedFileType(fileName, mimeType),
        mimeType,
        url,
        size: effectiveSize,
      });
    }
  }, [isOpen, fileName, mimeType, url, effectiveSize]);

  useEffect(() => {
    if (!splitScreenFile) {
      setActiveMobilePane("primary");
    }
  }, [splitScreenFile]);

  const handleClose = useCallback(() => {
    onClose();
  }, [onClose]);

  // Mouse / Touch drag listener for adjustable split divider
  useEffect(() => {
    if (!isDraggingSplit) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!splitContainerRef.current) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const rawPercent = ((e.clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.max(20, Math.min(80, Math.round(rawPercent))));
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (!splitContainerRef.current || !e.touches[0]) return;
      const rect = splitContainerRef.current.getBoundingClientRect();
      const rawPercent = ((e.touches[0].clientX - rect.left) / rect.width) * 100;
      setSplitRatio(Math.max(20, Math.min(80, Math.round(rawPercent))));
    };

    const handleDragEnd = () => setIsDraggingSplit(false);

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleDragEnd);
    window.addEventListener("touchmove", handleTouchMove);
    window.addEventListener("touchend", handleDragEnd);

    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleDragEnd);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("touchend", handleDragEnd);
    };
  }, [isDraggingSplit]);

  // Keyboard navigation shortcuts
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (["INPUT", "TEXTAREA"].includes((e.target as HTMLElement)?.tagName)) return;

      if (e.key === "Escape") {
        e.preventDefault();
        handleClose();
      } else if (e.key === "?" || e.key === "/") {
        e.preventDefault();
        setShowKeyboardHelp((prev) => !prev);
      } else if (e.key === "n" || e.key === "N") {
        e.preventDefault();
        setIsNightMode((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handleClose]);

  useEffect(() => {
    if (!isOpen && document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const renderCategoryIcon = () => {
    const cls = "w-4 h-4";
    if (meta.category === "image") return <ImageIcon className={cls} />;
    if (meta.category === "video") return <VideoIcon className={cls} />;
    if (meta.category === "audio") return <Music className={cls} />;
    if (meta.category === "sheet") return <FileSpreadsheet className={cls} />;
    if (meta.category === "code" || meta.category === "text") return <FileCode className={cls} />;
    if (meta.category === "archive") return <FileArchive className={cls} />;
    return <FileText className={cls} />;
  };

  return (
    <div
      className={`fixed inset-0 z-[9999] w-[100dvw] h-[100dvh] bg-background flex flex-col overflow-hidden transition-colors duration-200 ${
        isNightMode ? "dark bg-black text-white" : ""
      }`}
    >
      {/* Single Slim Sticky Header */}
      <header
        className="shrink-0 border-b border-border bg-card/95 backdrop-blur-md z-40"
        style={{ paddingTop: "env(safe-area-inset-top)" }}
      >
        <div className="h-14 px-2.5 sm:px-4 flex items-center justify-between gap-2 max-w-[1600px] mx-auto">
          {/* Left: File identity */}
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <div className="w-8 h-8 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              {renderCategoryIcon()}
            </div>
            <div className="min-w-0">
              <p className="text-xs sm:text-sm font-semibold text-foreground truncate" title={fileName}>
                {fileName}
              </p>
              <p className="text-[11px] text-muted-foreground font-mono tabular-nums truncate">
                {meta.extension ? meta.extension.toUpperCase() : "FILE"}
                {effectiveSize ? ` · ${formatBytes(effectiveSize)}` : ""}
              </p>
            </div>
          </div>

          {/* Right: Compact calm actions */}
          <div className="flex items-center gap-1 sm:gap-1.5 shrink-0">
            <Button
              size="icon"
              variant="ghost"
              onClick={() => setIsNightMode((n) => !n)}
              className={`h-9 w-9 rounded-lg ${
                isNightMode ? "text-amber-500 bg-amber-500/10" : "text-muted-foreground hover:text-foreground"
              }`}
              title="Toggle Night Mode (N)"
              aria-label="Toggle Night Mode"
            >
              {isNightMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </Button>

            <Button
              size="icon"
              variant="ghost"
              onClick={() => setShowKeyboardHelp((h) => !h)}
              className="h-9 w-9 rounded-lg text-muted-foreground hover:text-foreground hidden md:flex"
              title="Keyboard shortcuts (?)"
              aria-label="Keyboard shortcuts"
            >
              <Keyboard className="w-4 h-4" />
            </Button>

            <Button
              size="icon"
              variant="ghost"
              onClick={() => window.print()}
              className="h-9 w-9 rounded-lg text-muted-foreground hover:text-foreground hidden md:flex"
              title="Print"
              aria-label="Print"
            >
              <Printer className="w-4 h-4" />
            </Button>

            <Button
              size="icon"
              variant="ghost"
              onClick={() => window.open(url, "_blank")}
              className="h-9 w-9 rounded-lg text-muted-foreground hover:text-foreground hidden sm:flex"
              title="Open in browser tab"
              aria-label="Open in browser tab"
            >
              <ExternalLink className="w-4 h-4" />
            </Button>

            <Button
              size="sm"
              variant={splitScreenFile ? "default" : "outline"}
              onClick={() => setIsSplitPickerOpen(true)}
              className="h-9 px-2.5 rounded-lg text-xs font-medium gap-1.5 whitespace-nowrap"
              title={splitScreenFile ? "Switch Split File" : "Split Screen"}
              aria-label={splitScreenFile ? "Switch Split File" : "Split Screen"}
            >
              <Columns className="w-3.5 h-3.5" />
              <span className="hidden lg:inline">{splitScreenFile ? "Split Active" : "Split"}</span>
            </Button>

            <Button
              size="icon"
              variant="outline"
              onClick={() => setIsExportShareOpen(true)}
              className="h-9 w-9 rounded-lg text-foreground sm:hidden"
              aria-label="Share file"
            >
              <Share2 className="w-3.5 h-3.5" />
            </Button>

            <Button
              size="sm"
              variant="outline"
              onClick={() => setIsExportShareOpen(true)}
              className="hidden sm:inline-flex h-9 px-3 rounded-lg text-xs font-medium gap-1.5 whitespace-nowrap"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span className="hidden md:inline">Share</span>
            </Button>

            <Button
              size="icon"
              variant="outline"
              asChild
              className="h-9 w-9 rounded-lg sm:hidden"
              aria-label="Download file"
            >
              <a href={effectiveDownloadUrl} download={fileName}>
                <Download className="w-3.5 h-3.5" />
              </a>
            </Button>

            <Button
              size="sm"
              variant="outline"
              asChild
              className="hidden sm:inline-flex h-9 px-3 rounded-lg text-xs font-medium gap-1.5 whitespace-nowrap"
            >
              <a href={effectiveDownloadUrl} download={fileName}>
                <Download className="w-3.5 h-3.5" />
                <span className="hidden md:inline">Download</span>
              </a>
            </Button>

            <Button
              size="icon"
              variant="secondary"
              onClick={handleClose}
              className="h-9 w-9 rounded-lg text-foreground hover:bg-secondary/80"
              title="Close Fullscreen (ESC)"
              aria-label="Close Fullscreen"
            >
              <X className="w-4 h-4" />
            </Button>
          </div>
        </div>

        {/* Mobile Split Pane Tab Switcher (replaces unreadable 50/50 split on phones) */}
        {isMobile && splitScreenFile && (
          <div className="px-3 pb-2 flex items-center gap-2">
            <div className="flex-1 grid grid-cols-2 bg-secondary p-0.5 rounded-lg">
              <button
                type="button"
                onClick={() => setActiveMobilePane("primary")}
                className={`h-8 px-2 text-xs font-medium rounded-md truncate transition-colors ${
                  activeMobilePane === "primary"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground"
                }`}
              >
                {fileName}
              </button>
              <button
                type="button"
                onClick={() => setActiveMobilePane("split")}
                className={`h-8 px-2 text-xs font-medium rounded-md truncate transition-colors ${
                  activeMobilePane === "split"
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground"
                }`}
              >
                {splitScreenFile.name}
              </button>
            </div>
            <button
              type="button"
              onClick={() => setSplitScreenFile(null)}
              aria-label="Close split file"
              className="h-9 w-9 rounded-lg flex items-center justify-center text-muted-foreground hover:text-destructive hover:bg-destructive/10 shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
      </header>

      {/* Main Stage Canvas */}
      <main
        id="fullscreen-canvas"
        ref={splitContainerRef}
        className="flex-1 min-h-0 w-full flex overflow-hidden p-1.5 sm:p-3"
        style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
      >
        <div className="w-full h-full max-w-[1600px] mx-auto flex items-stretch overflow-hidden rounded-xl border border-border bg-card">
          {/* Primary View Pane */}
          <div
            style={{
              width: !isMobile && splitScreenFile ? `${splitRatio}%` : "100%",
            }}
            className={`h-full min-h-0 min-w-0 flex flex-col overflow-hidden ${
              isMobile && splitScreenFile && activeMobilePane !== "primary" ? "hidden" : ""
            }`}
          >
            {!isMobile && splitScreenFile && (
              <div className="flex items-center justify-between px-3 py-1.5 border-b border-border bg-secondary/40 shrink-0 text-xs font-medium text-foreground">
                <span className="truncate flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-primary shrink-0" />
                  <span className="truncate">{fileName}</span>
                </span>
                <span className="text-[11px] font-mono tabular-nums text-muted-foreground">{splitRatio}%</span>
              </div>
            )}
            <div className="flex-1 min-h-0 w-full overflow-auto">{children}</div>
          </div>

          {/* Draggable Split Divider (desktop/tablet only) */}
          {!isMobile && splitScreenFile && (
            <div
              onMouseDown={() => setIsDraggingSplit(true)}
              onTouchStart={() => setIsDraggingSplit(true)}
              className="w-2.5 h-full cursor-col-resize bg-border/60 hover:bg-primary/40 active:bg-primary transition-colors flex items-center justify-center shrink-0 select-none group"
              title="Drag to resize split panes (Double click to reset 50/50)"
              onDoubleClick={() => setSplitRatio(50)}
            >
              <div className="w-0.5 h-8 rounded-full bg-muted-foreground/60 group-hover:bg-primary transition-colors" />
            </div>
          )}

          {/* Secondary Split Pane */}
          {splitScreenFile && (
            <div
              style={{
                width: !isMobile ? `${100 - splitRatio}%` : "100%",
              }}
              className={`h-full min-h-0 min-w-0 flex flex-col overflow-hidden ${
                isMobile && activeMobilePane !== "split" ? "hidden" : ""
              }`}
            >
              {!isMobile && (
                <div className="flex items-center justify-between px-3 py-1.5 border-b border-border bg-secondary/40 shrink-0 text-xs gap-2">
                  <span className="font-medium text-foreground truncate">{splitScreenFile.name}</span>

                  <div className="flex items-center gap-1 shrink-0">
                    <div className="hidden lg:flex items-center gap-0.5 bg-background p-0.5 rounded-md border border-border">
                      {[33, 50, 67].map((ratio) => (
                        <button
                          key={ratio}
                          type="button"
                          onClick={() => setSplitRatio(ratio)}
                          className={`px-1.5 py-0.5 text-[10px] font-mono font-medium rounded ${
                            splitRatio === ratio
                              ? "bg-primary text-primary-foreground"
                              : "text-muted-foreground hover:text-foreground"
                          }`}
                        >
                          {ratio === 33 ? "1:2" : ratio === 50 ? "1:1" : "2:1"}
                        </button>
                      ))}
                    </div>

                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setIsSplitPickerOpen(true)}
                      className="h-6 px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                      title="Change Document"
                    >
                      <ArrowLeftRight className="w-3 h-3 mr-1" />
                      Switch
                    </Button>

                    <Button
                      size="icon"
                      variant="ghost"
                      onClick={() => setSplitScreenFile(null)}
                      className="h-6 w-6 rounded-md text-muted-foreground hover:text-destructive"
                      title="Close Split View"
                      aria-label="Close Split View"
                    >
                      <X className="w-3.5 h-3.5" />
                    </Button>
                  </div>
                </div>
              )}

              <div className="flex-1 min-h-0 w-full overflow-auto">
                {splitScreenFile.url ? (
                  <UniversalFilePreview
                    url={splitScreenFile.url}
                    fileName={splitScreenFile.name}
                    mimeType={splitScreenFile.mimeType}
                    size={splitScreenFile.size}
                    layoutMode="contained"
                  />
                ) : (
                  <div className="h-full flex items-center justify-center p-6">
                    <p className="text-xs text-muted-foreground">No preview URL available</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </main>

      {/* Split Screen File Picker Modal */}
      {isSplitPickerOpen && (
        <div
          className="fixed inset-0 z-[120000] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setIsSplitPickerOpen(false)}
        >
          <div
            className="bg-card text-card-foreground border border-border p-5 rounded-2xl max-w-md w-full space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-border/80 pb-3">
              <div>
                <h3 className="text-sm sm:text-base font-semibold text-foreground flex items-center gap-2">
                  <Columns className="w-4 h-4 text-primary" />
                  <span>Choose File for Split View</span>
                </h3>
                <p className="text-xs text-muted-foreground">Compare another document side by side</p>
              </div>
              <Button size="icon" variant="ghost" onClick={() => setIsSplitPickerOpen(false)} className="h-8 w-8 rounded-lg">
                <X className="w-4 h-4" />
              </Button>
            </div>

            <div className="relative">
              <Search className="w-4 h-4 text-muted-foreground absolute left-3 top-2.5" />
              <Input
                value={splitSearchQuery}
                onChange={(e) => setSplitSearchQuery(e.target.value)}
                placeholder="Search vault or recent files..."
                className="pl-9 h-9 rounded-xl text-xs"
              />
            </div>

            <div className="max-h-64 overflow-y-auto space-y-1 pr-1">
              {vaultFiles && vaultFiles.length > 0 ? (
                vaultFiles
                  .filter(
                    (f) =>
                      f.originalName !== fileName &&
                      (!splitSearchQuery || f.originalName.toLowerCase().includes(splitSearchQuery.toLowerCase())),
                  )
                  .map((vf) => (
                    <button
                      type="button"
                      key={vf.id}
                      onClick={() => {
                        setSplitScreenFile({
                          id: vf.id,
                          name: vf.originalName,
                          type: mapToMinimizedFileType(vf.originalName, vf.mimeType),
                          mimeType: vf.mimeType,
                          url: vf.storagePath ? getFileUrl(vf.storagePath) : `/api/files/${vf.id}/download`,
                          size: vf.size,
                        });
                        setActiveMobilePane("split");
                        setIsSplitPickerOpen(false);
                        toast({ title: "Split View Opened", description: `Comparing against ${vf.originalName}` });
                      }}
                      className="w-full min-h-[44px] flex items-center justify-between p-2.5 rounded-xl hover:bg-secondary cursor-pointer text-xs border border-transparent hover:border-border transition-colors text-left"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileText className="w-4 h-4 text-primary shrink-0" />
                        <span className="font-medium text-foreground truncate">{vf.originalName}</span>
                      </div>
                      <span className="text-[11px] font-mono tabular-nums text-muted-foreground shrink-0 ml-2">
                        {formatBytes(vf.size)}
                      </span>
                    </button>
                  ))
              ) : recentFiles.length > 0 ? (
                recentFiles
                  .filter(
                    (rf) =>
                      rf.name !== fileName &&
                      (!splitSearchQuery || rf.name.toLowerCase().includes(splitSearchQuery.toLowerCase())),
                  )
                  .map((rf) => (
                    <button
                      type="button"
                      key={rf.id}
                      onClick={() => {
                        setSplitScreenFile(rf);
                        setActiveMobilePane("split");
                        setIsSplitPickerOpen(false);
                        toast({ title: "Split View Opened", description: `Comparing against ${rf.name}` });
                      }}
                      className="w-full min-h-[44px] flex items-center justify-between p-2.5 rounded-xl hover:bg-secondary cursor-pointer text-xs border border-transparent hover:border-border transition-colors text-left"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <FileText className="w-4 h-4 text-primary shrink-0" />
                        <span className="font-medium text-foreground truncate">{rf.name}</span>
                      </div>
                      <span className="text-[11px] font-mono text-muted-foreground shrink-0 ml-2">Recent</span>
                    </button>
                  ))
              ) : (
                <p className="text-center py-6 text-xs text-muted-foreground">No other files available in vault.</p>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Keyboard Shortcuts Guide */}
      {showKeyboardHelp && (
        <div
          className="fixed inset-0 z-[120000] bg-black/60 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShowKeyboardHelp(false)}
        >
          <div
            className="bg-card border border-border shadow-2xl rounded-2xl p-5 max-w-sm w-full space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-foreground flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-primary" />
                Shortcuts
              </h3>
              <button
                type="button"
                onClick={() => setShowKeyboardHelp(false)}
                className="p-1 text-muted-foreground hover:text-foreground rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2 text-xs font-mono">
              <div className="flex items-center justify-between p-2 rounded-lg bg-secondary/50">
                <span className="text-muted-foreground font-sans">Close Fullscreen</span>
                <kbd className="px-2 py-0.5 rounded bg-background border text-[10px] font-bold">ESC</kbd>
              </div>
              <div className="flex items-center justify-between p-2 rounded-lg bg-secondary/50">
                <span className="text-muted-foreground font-sans">Toggle Night Mode</span>
                <kbd className="px-2 py-0.5 rounded bg-background border text-[10px] font-bold">N</kbd>
              </div>
              <div className="flex items-center justify-between p-2 rounded-lg bg-secondary/50">
                <span className="text-muted-foreground font-sans">Play / Pause Media</span>
                <kbd className="px-2 py-0.5 rounded bg-background border text-[10px] font-bold">Space</kbd>
              </div>
              <div className="flex items-center justify-between p-2 rounded-lg bg-secondary/50">
                <span className="text-muted-foreground font-sans">Skip 5s</span>
                <kbd className="px-2 py-0.5 rounded bg-background border text-[10px] font-bold">← / →</kbd>
              </div>
            </div>

            <Button size="sm" onClick={() => setShowKeyboardHelp(false)} className="w-full rounded-xl text-xs font-medium">
              Done
            </Button>
          </div>
        </div>
      )}

      {/* Multi-App Export & Share Modal */}
      <ExportShareModal
        isOpen={isExportShareOpen}
        onClose={() => setIsExportShareOpen(false)}
        fileName={fileName}
        fileSize={effectiveSize}
        mimeType={mimeType}
        shareUrl={url}
        downloadUrl={effectiveDownloadUrl}
        customNote={`Viewing shared file: ${fileName}`}
      />
    </div>
  );
}
