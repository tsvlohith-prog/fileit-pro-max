import {
  MoreVertical,
  Copy,
  Trash2,
  Download,
  ExternalLink,
  Eye,
  FolderInput,
  Star,
  Clock,
  ArrowRightLeft,
  Columns,
  Share2,
  Lock,
} from "lucide-react";
import { formatBytes } from "@/lib/utils";
import { getFileDownloadUrl, getFileUrl } from "@/lib/storage";
import { formatDistanceToNow } from "date-fns";
import type { FileRecord } from "@workspace/api-client-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { useLocation } from "wouter";
import { motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { formatTimeRemaining } from "@/lib/rooms-storage";
import { inspectFileType } from "@/lib/file-type-helpers";
import { FileInterchangeModal } from "@/components/file-interchange-modal";
import { useDynamicBubble } from "@/components/dynamic-bubble-context";
import { ExportShareModal } from "@/components/export-share-modal";
import { PasswordProtectDialog } from "@/components/password-protect-dialog";
import { mapToMinimizedFileType } from "@/components/universal-file-preview";
import { useIsMobile } from "@/hooks/use-mobile";

interface FileCardProps {
  file: FileRecord;
  onDelete?: (id: string) => void;
  onMove?: (id: string) => void;
  showActions?: boolean;
  index?: number;
}

const DOUBLE_TAP_WINDOW_MS = 380;
const DOUBLE_TAP_MAX_MOVE_PX = 28;

export function FileCard({ file, onDelete, onMove, showActions = true }: FileCardProps) {
  const { setSplitScreenFile } = useDynamicBubble();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [, setLocation] = useLocation();
  const isMobile = useIsMobile();
  const shareUrl = `${window.location.origin}/share/${file.shareToken}`;
  const [isDragging, setIsDragging] = useState(false);
  const [isArmed, setIsArmed] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isInterchangeOpen, setIsInterchangeOpen] = useState(false);
  const [isExportShareOpen, setIsExportShareOpen] = useState(false);
  const [isPasswordDialogOpen, setIsPasswordDialogOpen] = useState(false);
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const armTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileMeta = inspectFileType(file.originalName, file.mimeType);

  const isProtected = Boolean(file.password || (file as any).isProtected);
  const isInherited = Boolean((file as any).isInherited);
  const hasOwnPassword = Boolean((file as any).hasPassword || (file.password && !isInherited));

  useEffect(() => {
    return () => {
      if (armTimerRef.current) clearTimeout(armTimerRef.current);
    };
  }, []);

  const openFile = () => {
    setIsArmed(false);
    lastTapRef.current = null;
    if (armTimerRef.current) clearTimeout(armTimerRef.current);
    setLocation(`/view/${file.id}`);
  };

  const runAfterMenuClose = (fn: () => void) => {
    setIsMenuOpen(false);
    // Allow mobile bottom sheet focus/overlay to release cleanly before opening dialogs
    if (isMobile) {
      setTimeout(fn, 140);
    } else {
      fn();
    }
  };

  const handleCardTap = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest("button, a, [data-file-action]")) return;

    const now = Date.now();
    const prev = lastTapRef.current;
    const withinWindow = prev && now - prev.time <= DOUBLE_TAP_WINDOW_MS;
    const withinDistance =
      prev &&
      Math.abs(e.clientX - prev.x) < DOUBLE_TAP_MAX_MOVE_PX &&
      Math.abs(e.clientY - prev.y) < DOUBLE_TAP_MAX_MOVE_PX;

    if (withinWindow && withinDistance) {
      openFile();
      return;
    }

    lastTapRef.current = { time: now, x: e.clientX, y: e.clientY };
    setIsArmed(true);
    if (armTimerRef.current) clearTimeout(armTimerRef.current);
    armTimerRef.current = setTimeout(() => {
      setIsArmed(false);
      lastTapRef.current = null;
    }, 1200);
  };

  const handleSplitScreen = () => {
    setSplitScreenFile({
      id: file.id,
      name: file.originalName,
      type: mapToMinimizedFileType(file.originalName, file.mimeType),
      mimeType: file.mimeType,
      url: getFileUrl(file.storagePath),
      size: file.size,
    });
    setLocation(`/view/${file.id}`);
  };

  const toggleStar = async () => {
    try {
      const res = await fetch(`/api/files/${file.id}/star`, { method: "PUT" });
      if (res.ok) {
        queryClient.invalidateQueries({ queryKey: ["/api/files"] });
        queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
        toast({
          title: file.isStarred ? "Unstarred" : "Starred",
          description: file.isStarred ? "File will expire normally." : "File will be kept forever.",
        });
      }
    } catch {
      toast({ variant: "destructive", title: "Error", description: "Failed to update file." });
    }
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast({ title: "Link copied", description: "Share link copied to clipboard." });
    } catch {
      toast({ variant: "destructive", title: "Failed to copy" });
    }
  };

  const handleDownload = async () => {
    try {
      await fetch(`/api/files/${file.id}/download`, { method: "POST" }).catch(() => {});
      queryClient.invalidateQueries({ queryKey: ["/api/files"] });
      queryClient.invalidateQueries({ queryKey: ["/api/files/stats"] });
    } catch {
      // Proceed with direct download even if count ping fails
    }
    const link = document.createElement("a");
    link.href = getFileDownloadUrl(file.storagePath);
    link.download = file.originalName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    toast({ title: "Download started", description: `Downloading ${file.originalName}` });
  };

  const handleChangeExpiration = () => {
    const event = new CustomEvent("change-file-expiration", {
      detail: { fileId: file.id, originalName: file.originalName, currentExpiresAt: file.expiresAt },
      bubbles: true,
    });
    window.dispatchEvent(event);
  };

  const handleDragStart = (e: React.DragEvent) => {
    setIsDragging(true);
    e.dataTransfer.setData("fileId", file.id);
    e.dataTransfer.setData("fileName", file.originalName);
    e.dataTransfer.effectAllowed = "move";
    const ghost = document.createElement("div");
    ghost.textContent = file.originalName;
    ghost.className =
      "bg-primary text-primary-foreground px-4 py-2 rounded-xl text-sm font-semibold shadow-lg pointer-events-none";
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 0, 20);
    setTimeout(() => document.body.removeChild(ghost), 0);
  };

  const handleDragEnd = () => setIsDragging(false);

  const lockLabel = hasOwnPassword
    ? "Manage Password Lock"
    : isInherited
      ? "Override Password Lock"
      : "Set Password Lock";

  const relativeDate = (() => {
    const d = file.createdAt ? new Date(file.createdAt) : null;
    return d && !Number.isNaN(d.getTime()) ? formatDistanceToNow(d, { addSuffix: true }) : "recently";
  })();

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.15 } }}
      transition={{ duration: 0.18 }}
      draggable={!!onMove}
      onDragStart={handleDragStart}
      onDragEnd={handleDragEnd}
      onClick={handleCardTap}
      role="group"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" && e.target === e.currentTarget) {
          openFile();
        }
      }}
      className={`fileit-double-tap-card group flex items-center justify-between p-3.5 sm:px-4 sm:py-3.5 rounded-xl border transition-colors gap-3 select-none ${
        onMove ? "cursor-pointer sm:cursor-move" : "cursor-pointer"
      } ${
        isDragging
          ? "border-primary/60 opacity-40 scale-[0.99] bg-card"
          : isArmed
            ? "border-primary/60 bg-primary/[0.04]"
            : "border-border/80 bg-card hover:border-foreground/20"
      }`}
    >
      <div className="flex items-center gap-3.5 min-w-0 flex-1">
        <div className="w-10 h-10 shrink-0 rounded-lg bg-secondary/70 flex items-center justify-center border border-border/50">
          {fileMeta.icon}
        </div>
        <div className="min-w-0 flex-1 flex flex-col overflow-hidden">
          <div className="flex items-center gap-2 min-w-0">
            <p
              className="text-sm font-semibold truncate text-foreground transition-colors"
              title={`${file.originalName} (double-tap to open)`}
            >
              {file.originalName}
            </p>
            {isProtected && (
              <button
                type="button"
                data-file-action="lock"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-600 dark:text-amber-400 hover:underline shrink-0 cursor-pointer"
                title={isInherited ? "Protected by folder lock" : "Protected by file password"}
                onClick={(e) => {
                  e.stopPropagation();
                  setIsPasswordDialogOpen(true);
                }}
              >
                <Lock className="w-3 h-3" />
                <span>{isInherited ? "Folder Lock" : "Locked"}</span>
              </button>
            )}
            {file.isStarred && (
              <Star className="w-3.5 h-3.5 fill-amber-400 text-amber-400 shrink-0" />
            )}
          </div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground mt-0.5 flex-wrap font-mono tabular-nums">
            {isArmed ? (
              <span className="font-sans font-medium text-primary">Tap again to open</span>
            ) : (
              <>
                <span className="font-medium text-foreground/75">{fileMeta.badgeLabel}</span>
                <span aria-hidden="true">·</span>
                <span className="shrink-0">{formatBytes(file.size)}</span>
                <span aria-hidden="true">·</span>
                <span>{relativeDate}</span>
                {file.downloadCount !== undefined && file.downloadCount > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      {file.downloadCount} {file.downloadCount === 1 ? "dl" : "dls"}
                    </span>
                  </>
                )}
                {file.expiresAt && !file.isStarred && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span
                      className={`inline-flex items-center gap-1 ${
                        formatTimeRemaining(file.expiresAt).isUrgent ? "text-amber-600 dark:text-amber-400 font-medium" : ""
                      }`}
                    >
                      <Clock className="w-3 h-3 shrink-0" />
                      <span>{formatTimeRemaining(file.expiresAt).text}</span>
                    </span>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {showActions && (
        <div className="flex items-center gap-1 shrink-0" data-file-action="toolbar">
          <Button
            variant="ghost"
            size="icon"
            className="hidden sm:inline-flex h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary"
            title="Copy Share Link"
            onClick={(e) => {
              e.stopPropagation();
              copyLink();
            }}
          >
            <Copy className="w-3.5 h-3.5" />
          </Button>

          <Button
            variant="ghost"
            size="sm"
            className="hidden sm:inline-flex h-8 px-2.5 rounded-lg text-xs font-medium text-muted-foreground hover:text-foreground hover:bg-secondary whitespace-nowrap shrink-0"
            onClick={(e) => {
              e.stopPropagation();
              openFile();
            }}
            title="View file"
          >
            <Eye className="w-3.5 h-3.5 mr-1.5" />
            View
          </Button>

          <Button
            variant="outline"
            size="sm"
            className="hidden sm:inline-flex h-8 px-2.5 rounded-lg text-xs font-medium border-border/80 whitespace-nowrap shrink-0"
            onClick={(e) => {
              e.stopPropagation();
              handleDownload();
            }}
          >
            <Download className="w-3.5 h-3.5 mr-1.5" />
            Download
          </Button>

          {isMobile ? (
            <>
              <Button
                variant="ghost"
                size="icon"
                aria-label={`More actions for ${file.originalName}`}
                className="h-10 w-10 rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary"
                onClick={(e) => {
                  e.stopPropagation();
                  setIsMenuOpen(true);
                }}
              >
                <MoreVertical className="w-4 h-4" />
              </Button>

              <Drawer open={isMenuOpen} onOpenChange={setIsMenuOpen}>
                <DrawerContent
                  className="rounded-t-3xl pb-[max(1.25rem,env(safe-area-inset-bottom))]"
                  onClick={(e) => e.stopPropagation()}
                >
                  <DrawerHeader className="text-left pb-3 border-b border-border/70">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-10 h-10 shrink-0 rounded-xl bg-secondary flex items-center justify-center border border-border/50">
                        {fileMeta.icon}
                      </div>
                      <div className="min-w-0 flex-1">
                        <DrawerTitle className="text-sm font-semibold truncate text-foreground">
                          {file.originalName}
                        </DrawerTitle>
                        <p className="text-xs text-muted-foreground font-mono tabular-nums mt-0.5 truncate">
                          {fileMeta.badgeLabel} · {formatBytes(file.size)} · {relativeDate}
                        </p>
                      </div>
                    </div>
                  </DrawerHeader>

                  {/* Quick 4-up action grid */}
                  <div className="grid grid-cols-4 gap-2 px-4 pt-4 pb-3 border-b border-border/70">
                    <button
                      type="button"
                      onClick={() => runAfterMenuClose(openFile)}
                      className="min-h-[60px] rounded-2xl bg-secondary/70 hover:bg-secondary active:scale-[0.98] transition-all flex flex-col items-center justify-center gap-1.5 text-foreground"
                    >
                      <Eye className="w-4 h-4" />
                      <span className="text-[11px] font-medium">View</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => runAfterMenuClose(handleDownload)}
                      className="min-h-[60px] rounded-2xl bg-secondary/70 hover:bg-secondary active:scale-[0.98] transition-all flex flex-col items-center justify-center gap-1.5 text-foreground"
                    >
                      <Download className="w-4 h-4" />
                      <span className="text-[11px] font-medium">Download</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => runAfterMenuClose(copyLink)}
                      className="min-h-[60px] rounded-2xl bg-secondary/70 hover:bg-secondary active:scale-[0.98] transition-all flex flex-col items-center justify-center gap-1.5 text-foreground"
                    >
                      <Copy className="w-4 h-4" />
                      <span className="text-[11px] font-medium">Copy Link</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => runAfterMenuClose(() => setIsExportShareOpen(true))}
                      className="min-h-[60px] rounded-2xl bg-secondary/70 hover:bg-secondary active:scale-[0.98] transition-all flex flex-col items-center justify-center gap-1.5 text-foreground"
                    >
                      <Share2 className="w-4 h-4" />
                      <span className="text-[11px] font-medium">Share</span>
                    </button>
                  </div>

                  {/* Categorized action rows */}
                  <div className="px-3 py-2 max-h-[55vh] overflow-y-auto space-y-2">
                    <div>
                      <p className="px-3 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">Workspace</p>
                      <button
                        type="button"
                        onClick={() => runAfterMenuClose(handleSplitScreen)}
                        className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
                      >
                        <Columns className="w-4 h-4 text-muted-foreground shrink-0" />
                        <span>Open Split Screen</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => runAfterMenuClose(() => setIsInterchangeOpen(true))}
                        className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
                      >
                        <ArrowRightLeft className="w-4 h-4 text-muted-foreground shrink-0" />
                        <span>Convert Format</span>
                      </button>
                      {onMove && (
                        <button
                          type="button"
                          onClick={() => runAfterMenuClose(toggleStar)}
                          className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
                        >
                          <Star
                            className={`w-4 h-4 shrink-0 ${
                              file.isStarred ? "fill-amber-400 text-amber-400" : "text-muted-foreground"
                            }`}
                          />
                          <span>{file.isStarred ? "Unstar (Allow Expiry)" : "Star (Keep Forever)"}</span>
                        </button>
                      )}
                    </div>

                    <div className="h-px bg-border/70 mx-2" />

                    <div>
                      <p className="px-3 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">Security & Timing</p>
                      <button
                        type="button"
                        onClick={() => runAfterMenuClose(() => setIsPasswordDialogOpen(true))}
                        className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
                      >
                        <Lock className="w-4 h-4 text-muted-foreground shrink-0" />
                        <span>{lockLabel}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => runAfterMenuClose(handleChangeExpiration)}
                        className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
                      >
                        <Clock className="w-4 h-4 text-muted-foreground shrink-0" />
                        <span>Dissolve Timer</span>
                      </button>
                    </div>

                    <div className="h-px bg-border/70 mx-2" />

                    <div>
                      <p className="px-3 pt-1 pb-1 text-[11px] font-medium text-muted-foreground">Organize</p>
                      {onMove && (
                        <button
                          type="button"
                          onClick={() => runAfterMenuClose(() => onMove(file.id))}
                          className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
                        >
                          <FolderInput className="w-4 h-4 text-muted-foreground shrink-0" />
                          <span>Move to Folder</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => runAfterMenuClose(() => window.open(shareUrl, "_blank"))}
                        className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-foreground hover:bg-secondary active:bg-secondary"
                      >
                        <ExternalLink className="w-4 h-4 text-muted-foreground shrink-0" />
                        <span>Open Share Page</span>
                      </button>
                    </div>

                    {onDelete && (
                      <>
                        <div className="h-px bg-border/70 mx-2" />
                        <button
                          type="button"
                          onClick={() => runAfterMenuClose(() => onDelete(file.id))}
                          className="w-full min-h-[46px] px-3 rounded-xl flex items-center gap-3 text-sm font-medium text-destructive hover:bg-destructive/10 active:bg-destructive/10"
                        >
                          <Trash2 className="w-4 h-4 shrink-0" />
                          <span>Delete File</span>
                        </button>
                      </>
                    )}
                  </div>
                </DrawerContent>
              </Drawer>
            </>
          ) : (
            <DropdownMenu open={isMenuOpen} onOpenChange={setIsMenuOpen}>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`More actions for ${file.originalName}`}
                  className="h-8 w-8 rounded-lg text-muted-foreground hover:text-foreground"
                  onClick={(e) => e.stopPropagation()}
                >
                  <MoreVertical className="w-4 h-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-56 rounded-xl p-1.5"
                onClick={(e) => e.stopPropagation()}
              >
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground py-1">
                    Workspace
                  </DropdownMenuLabel>
                  <DropdownMenuItem onClick={handleSplitScreen} className="rounded-lg gap-2">
                    <Columns className="w-4 h-4 text-muted-foreground" />
                    <span>Open Split Screen</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setIsExportShareOpen(true)} className="rounded-lg gap-2">
                    <Share2 className="w-4 h-4 text-muted-foreground" />
                    <span>Share to Apps</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => setIsInterchangeOpen(true)} className="rounded-lg gap-2">
                    <ArrowRightLeft className="w-4 h-4 text-muted-foreground" />
                    <span>Convert Format</span>
                  </DropdownMenuItem>
                  {onMove && (
                    <DropdownMenuItem onClick={toggleStar} className="rounded-lg gap-2">
                      <Star
                        className={`w-4 h-4 ${
                          file.isStarred ? "fill-amber-400 text-amber-400" : "text-muted-foreground"
                        }`}
                      />
                      <span>{file.isStarred ? "Unstar (Allow Expiry)" : "Star (Keep Forever)"}</span>
                    </DropdownMenuItem>
                  )}
                </DropdownMenuGroup>

                <DropdownMenuSeparator />

                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground py-1">
                    Security & Timing
                  </DropdownMenuLabel>
                  <DropdownMenuItem onClick={() => setIsPasswordDialogOpen(true)} className="rounded-lg gap-2">
                    <Lock className="w-4 h-4 text-muted-foreground" />
                    <span>{lockLabel}</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={handleChangeExpiration} className="rounded-lg gap-2">
                    <Clock className="w-4 h-4 text-muted-foreground" />
                    <span>Dissolve Timer</span>
                  </DropdownMenuItem>
                </DropdownMenuGroup>

                <DropdownMenuSeparator />

                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-[11px] font-medium text-muted-foreground py-1">
                    Organize
                  </DropdownMenuLabel>
                  {onMove && (
                    <DropdownMenuItem onClick={() => onMove(file.id)} className="rounded-lg gap-2">
                      <FolderInput className="w-4 h-4 text-muted-foreground" />
                      <span>Move to Folder</span>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem onClick={() => window.open(shareUrl, "_blank")} className="rounded-lg gap-2">
                    <ExternalLink className="w-4 h-4 text-muted-foreground" />
                    <span>Open Share Page</span>
                  </DropdownMenuItem>
                </DropdownMenuGroup>

                {onDelete && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="rounded-lg gap-2 text-destructive focus:text-destructive focus:bg-destructive/10"
                      onClick={() => onDelete(file.id)}
                    >
                      <Trash2 className="w-4 h-4" />
                      <span>Delete File</span>
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}

      <FileInterchangeModal
        isOpen={isInterchangeOpen}
        onClose={() => setIsInterchangeOpen(false)}
        fileId={file.id}
        fileName={file.originalName}
        mimeType={file.mimeType}
        fileUrl={getFileUrl(file.storagePath)}
        onSaveToLibrary={() => {
          queryClient.invalidateQueries({ queryKey: ["/api/files"] });
          queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
        }}
      />

      <ExportShareModal
        isOpen={isExportShareOpen}
        onClose={() => setIsExportShareOpen(false)}
        fileName={file.originalName}
        fileSize={file.size}
        mimeType={file.mimeType}
        shareUrl={shareUrl}
        downloadUrl={getFileDownloadUrl(file.storagePath)}
        customNote={`Shared file: ${file.originalName}`}
      />

      <PasswordProtectDialog
        isOpen={isPasswordDialogOpen}
        onClose={() => setIsPasswordDialogOpen(false)}
        targetId={file.id}
        targetName={file.originalName}
        type="file"
        isProtected={isProtected}
        isInherited={isInherited}
        hasOwnPassword={hasOwnPassword}
      />
    </motion.div>
  );
}

export function FileCardSkeleton() {
  return (
    <div className="flex items-center justify-between p-4 rounded-xl border border-border bg-card">
      <div className="flex items-center gap-4 w-full">
        <div className="w-10 h-10 shrink-0 rounded-lg bg-muted animate-pulse" />
        <div className="flex flex-col gap-2 w-full max-w-[200px]">
          <div className="h-4 bg-muted rounded animate-pulse w-full" />
          <div className="h-3 bg-muted rounded animate-pulse w-2/3" />
        </div>
      </div>
    </div>
  );
}
