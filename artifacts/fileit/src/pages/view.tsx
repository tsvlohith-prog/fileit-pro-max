import { useRoute, useLocation } from "wouter";
import {
  useGetFile,
  getGetFileQueryKey,
  useListTextMessages,
  getListTextMessagesQueryKey,
} from "@workspace/api-client-react";
import { getFileDownloadUrl, getFileUrl } from "@/lib/storage";
import { formatBytes } from "@/lib/utils";
import { formatDistanceToNow } from "date-fns";
import {
  Download,
  ExternalLink,
  Copy,
  AlertCircle,
  ArrowLeft,
  Maximize2,
  MoreHorizontal,
  ArrowRightLeft,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";
import { TextMessageCard } from "@/components/text-message-card";
import { FileitLoader } from "@/components/brand/FileitLoader";
import { GlassmorphicUnlockModal } from "@/components/glassmorphic-unlock-modal";
import { FileInterchangeModal } from "@/components/file-interchange-modal";
import { FullscreenPreviewModal } from "@/components/fullscreen-preview-modal";
import { UniversalFilePreview, mapToMinimizedFileType } from "@/components/universal-file-preview";
import { useState, useEffect } from "react";
import { useDynamicBubble } from "@/components/dynamic-bubble-context";

export default function ViewPage() {
  const [, params] = useRoute("/view/:id");
  const fileId = params?.id;
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();

  const [unlockedFile, setUnlockedFile] = useState<any | null>(null);
  const [unlockedPassword, setUnlockedPassword] = useState<string | null>(null);

  const { data: initialFile, isLoading, isError } = useGetFile(fileId || "", {
    query: {
      enabled: !!fileId,
      queryKey: getGetFileQueryKey(fileId || ""),
      retry: false,
    },
  });

  const file = unlockedFile || initialFile;
  const isLocked = Boolean(file && ((file as any).isLocked || ((file as any).isProtected && !file.storagePath)));

  const [isInterchangeOpen, setIsInterchangeOpen] = useState(false);
  const [isFullscreenOpen, setIsFullscreenOpen] = useState(false);
  const { addRecentFile } = useDynamicBubble();

  const publicUrl = file && file.storagePath ? getFileUrl(file.storagePath, unlockedPassword || undefined) : "";
  const shareUrl = file ? `${window.location.origin}/share/${file.shareToken}` : "";

  const handleUnlock = async (password: string): Promise<boolean> => {
    if (!fileId) return false;
    try {
      const res = await fetch(`/api/files/${fileId}/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      if (data.file) {
        setUnlockedFile(data.file);
        setUnlockedPassword(password);
        queryClient.setQueryData(getGetFileQueryKey(fileId), data.file);
        toast({ title: "Unlocked successfully", description: "File is now accessible." });
        return true;
      }
      return false;
    } catch {
      return false;
    }
  };

  useEffect(() => {
    if (file && publicUrl) {
      const payload = {
        id: file.id,
        name: file.originalName,
        type: mapToMinimizedFileType(file.originalName, file.mimeType),
        mimeType: file.mimeType,
        url: publicUrl,
        size: file.size,
      };
      addRecentFile(payload);
    }
  }, [file?.id, publicUrl]);
  const { data: linkedMessages } = useListTextMessages(file ? { fileId: file.id } : undefined, {
    query: {
      enabled: !!file && !isLocked,
      queryKey: getListTextMessagesQueryKey(file ? { fileId: file.id } : undefined),
    },
  });

  const handleDownload = () => {
    if (!file || !file.storagePath) return;
    const link = document.createElement("a");
    link.href = getFileDownloadUrl(file.storagePath, unlockedPassword || undefined);
    link.download = file.originalName;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      toast({ title: "Share link copied!" });
    } catch {
      toast({ variant: "destructive", title: "Failed to copy" });
    }
  };

  if (isLoading) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-background">
        <FileitLoader size="lg" label="Retrieving file..." sublabel="Securing encrypted stream" />
      </div>
    );
  }

  if (isError || !file) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-background p-4">
        <div className="max-w-md w-full text-center space-y-4 bg-card p-8 rounded-2xl border border-border">
          <div className="w-16 h-16 bg-destructive/10 text-destructive rounded-full flex items-center justify-center mx-auto">
            <AlertCircle className="w-8 h-8" />
          </div>
          <h1 className="text-2xl font-bold">File not found</h1>
          <Button variant="outline" onClick={() => navigate("/files")}>
            Back to My Files
          </Button>
        </div>
      </div>
    );
  }

  if (isLocked) {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center bg-background p-4 relative selection:bg-purple-500/20">
        <GlassmorphicUnlockModal
          title={file.originalName}
          size={file.size}
          mimeType={file.mimeType}
          isInherited={(file as any).isInherited}
          subTitle={(file as any).isInherited ? "Protected by parent folder lock" : "Protected by custom file password"}
          onUnlock={handleUnlock}
          onCancel={() => navigate("/files")}
        />
      </div>
    );
  }

  return (
    <div className="min-h-[100dvh] bg-background">
      <div className="sticky top-0 z-40 bg-background/85 backdrop-blur-md border-b border-border">
        <div className="container mx-auto px-3 sm:px-4 h-14 flex items-center gap-2 sm:gap-3 max-w-5xl">
          <button
            type="button"
            onClick={() => navigate("/files")}
            aria-label="Back to My Files"
            className="flex items-center gap-1.5 min-h-[40px] px-1.5 -ml-1.5 rounded-lg text-sm text-muted-foreground hover:text-foreground hover:bg-secondary/60 transition-colors shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Back</span>
          </button>

          <div className="min-w-0 flex-1">
            <p className="font-semibold truncate text-sm text-foreground" title={file.originalName}>
              {file.originalName}
            </p>
            <p className="text-[11px] text-muted-foreground font-mono tabular-nums truncate">
              {formatBytes(file.size)} · {formatDistanceToNow(new Date(file.createdAt), { addSuffix: true })}
            </p>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setIsFullscreenOpen(true)}
              className="h-9 px-2.5 sm:px-3 rounded-lg gap-1.5 text-xs font-medium whitespace-nowrap"
              title="Open in Fullscreen"
              aria-label="Open in Fullscreen"
            >
              <Maximize2 className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Fullscreen</span>
            </Button>

            <Button
              size="sm"
              onClick={handleDownload}
              className="h-9 px-2.5 sm:px-3 rounded-lg gap-1.5 text-xs font-medium whitespace-nowrap"
              aria-label="Download file"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Download</span>
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="More file options"
                  className="h-9 w-9 rounded-lg text-muted-foreground hover:text-foreground"
                >
                  <MoreHorizontal className="w-4 h-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 rounded-xl p-1.5">
                <DropdownMenuItem onClick={handleCopyLink} className="rounded-lg gap-2">
                  <Copy className="w-4 h-4 text-muted-foreground" />
                  <span>Copy Link</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => window.open(shareUrl, "_blank")} className="rounded-lg gap-2">
                  <ExternalLink className="w-4 h-4 text-muted-foreground" />
                  <span>Open Share Page</span>
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => setIsInterchangeOpen(true)} className="rounded-lg gap-2">
                  <ArrowRightLeft className="w-4 h-4 text-muted-foreground" />
                  <span>Convert Format</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>

      <div className="container mx-auto px-2 sm:px-4 py-3 sm:py-6 max-w-5xl">
        <UniversalFilePreview
          url={publicUrl}
          mimeType={file.mimeType}
          fileName={file.originalName}
          size={file.size}
          shareUrl={shareUrl}
          onDownload={handleDownload}
          layoutMode="page-flow"
        />
        {linkedMessages && linkedMessages.length > 0 && (
          <section className="mt-8 space-y-3 px-1 sm:px-0">
            <h2 className="flex items-center gap-2 text-sm font-semibold text-muted-foreground">
              Text & code messages
            </h2>
            <div className="space-y-3">
              {linkedMessages.map((message) => (
                <TextMessageCard key={message.id} message={message} showDelete={false} />
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Fullscreen Viewer Modal */}
      {file && (
        <FullscreenPreviewModal
          isOpen={isFullscreenOpen}
          onClose={() => setIsFullscreenOpen(false)}
          fileName={file.originalName}
          mimeType={file.mimeType}
          size={file.size}
          url={publicUrl}
          downloadUrl={file.storagePath ? getFileDownloadUrl(file.storagePath, unlockedPassword || undefined) : publicUrl}
        >
          <UniversalFilePreview
            url={publicUrl}
            mimeType={file.mimeType}
            fileName={file.originalName}
            size={file.size}
            shareUrl={shareUrl}
            onDownload={handleDownload}
            layoutMode="contained"
          />
        </FullscreenPreviewModal>
      )}

      {file && (
        <FileInterchangeModal
          isOpen={isInterchangeOpen}
          onClose={() => setIsInterchangeOpen(false)}
          fileId={file.id}
          fileName={file.originalName}
          mimeType={file.mimeType}
          fileUrl={publicUrl}
          onSaveToLibrary={() => {
            toast({ title: "Saved to Library", description: "Successfully saved converted file to your files." });
          }}
        />
      )}
    </div>
  );
}
