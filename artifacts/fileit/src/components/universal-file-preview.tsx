import { Download } from "lucide-react";
import { FaAndroid } from "react-icons/fa";
import { Button } from "@/components/ui/button";
import { inspectFileType, getFileExtension } from "@/lib/file-type-helpers";
import { formatBytes } from "@/lib/utils";
import { ImageStudioPreview } from "@/components/image-studio-preview";
import { PdfStudioPreview } from "@/components/pdf-studio-preview";
import { MediaStudioPreview } from "@/components/media-studio-preview";
import { DocxStudioPreview } from "@/components/docx-studio-preview";
import { XlsxStudioPreview } from "@/components/xlsx-studio-preview";
import { PptxPreview } from "@/components/pptx-preview";
import { ArchivePreview } from "@/components/archive-preview";
import { TarGzipPreview } from "@/components/tar-gzip-preview";
import { FontPreview } from "@/components/font-preview";
import { CodePreview } from "@/components/code-preview";
import { BinaryInspectorPreview } from "@/components/binary-inspector-preview";

export type UniversalViewerKind =
  | "image"
  | "pdf"
  | "video"
  | "audio"
  | "docx"
  | "xlsx"
  | "pptx"
  | "tar_gz"
  | "archive"
  | "apk"
  | "font"
  | "code"
  | "binary";

export function resolveUniversalViewerKind(fileName: string, mimeType = ""): UniversalViewerKind {
  const lower = (fileName || "").toLowerCase();
  const mime = (mimeType || "").toLowerCase();
  const ext = getFileExtension(lower);
  const meta = inspectFileType(fileName, mimeType);

  if (meta.category === "apk") return "apk";
  if (["ttf", "otf", "woff", "woff2"].includes(ext) || mime.startsWith("font/")) return "font";
  if (["tar.gz", "tgz", "gz", "tar"].includes(ext) || mime === "application/gzip" || mime === "application/x-tar") {
    return "tar_gz";
  }
  if (["zip", "jar", "whl", "xpi", "crx"].includes(ext) || mime === "application/zip" || mime === "application/x-zip-compressed") {
    return "archive";
  }
  if (meta.category === "image") return "image";
  if (ext === "pdf" || mime === "application/pdf") return "pdf";
  if (["docx", "doc", "docm", "dotx", "rtf", "odt", "epub"].includes(ext)) return "docx";
  if (meta.category === "sheet" || ["xlsx", "xls", "xlsm", "csv", "tsv", "ods"].includes(ext)) return "xlsx";
  if (meta.category === "presentation" || ["pptx", "ppt", "pptm", "odp"].includes(ext)) return "pptx";
  if (meta.category === "video") return "video";
  if (meta.category === "audio") return "audio";
  if (meta.category === "code" || meta.category === "text") return "code";
  return "binary";
}

export function mapToMinimizedFileType(
  fileName: string,
  mimeType = ""
): "pdf" | "docx" | "xlsx" | "pptx" | "image" | "text" | "archive" | "audio" | "video" | "font" | "other" {
  const kind = resolveUniversalViewerKind(fileName, mimeType);
  if (kind === "pdf") return "pdf";
  if (kind === "docx") return "docx";
  if (kind === "xlsx") return "xlsx";
  if (kind === "pptx") return "pptx";
  if (kind === "image") return "image";
  if (kind === "code") return "text";
  if (kind === "archive" || kind === "tar_gz" || kind === "apk") return "archive";
  if (kind === "audio") return "audio";
  if (kind === "video") return "video";
  if (kind === "font") return "font";
  return "other";
}

export interface UniversalFilePreviewProps {
  url: string;
  fileName: string;
  mimeType?: string;
  size?: number;
  shareUrl?: string;
  onDownload?: () => void;
  className?: string;
  layoutMode?: "page-flow" | "contained";
}

export function UniversalFilePreview({
  url,
  fileName,
  mimeType = "",
  size,
  shareUrl,
  onDownload,
  className = "",
  layoutMode = "contained",
}: UniversalFilePreviewProps) {
  const kind = resolveUniversalViewerKind(fileName, mimeType);
  const triggerDownload = () => {
    if (onDownload) {
      onDownload();
      return;
    }
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  return (
    <div className={`w-full min-w-0 ${layoutMode === "contained" ? "h-full min-h-0" : ""} ${className}`}>
      {kind === "image" && <ImageStudioPreview url={url} fileName={fileName} size={size} />}
      {kind === "pdf" && (
        <PdfStudioPreview url={url} fileName={fileName} fileSize={size} shareUrl={shareUrl} />
      )}
      {kind === "video" && <MediaStudioPreview url={url} fileName={fileName} type="video" />}
      {kind === "audio" && <MediaStudioPreview url={url} fileName={fileName} type="audio" />}
      {kind === "docx" && <DocxStudioPreview url={url} fileName={fileName} layoutMode={layoutMode} />}
      {kind === "xlsx" && <XlsxStudioPreview url={url} fileName={fileName} fileSize={size} />}
      {kind === "pptx" && <PptxPreview url={url} fileName={fileName} />}
      {kind === "tar_gz" && <TarGzipPreview url={url} fileName={fileName} />}
      {kind === "archive" && <ArchivePreview url={url} fileName={fileName} />}
      {kind === "font" && <FontPreview url={url} fileName={fileName} />}
      {kind === "code" && <CodePreview url={url} fileName={fileName} />}
      {kind === "apk" && (
        <div className="space-y-4">
          <div className="flex flex-col sm:flex-row items-center justify-between gap-4 p-5 bg-card rounded-2xl border border-border">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-11 h-11 rounded-xl bg-emerald-500/15 border border-emerald-500/25 text-emerald-500 flex items-center justify-center shrink-0">
                <FaAndroid className="w-6 h-6" />
              </div>
              <div className="min-w-0 text-left">
                <p className="text-xs font-mono text-muted-foreground">Android Package · APK</p>
                <p className="text-sm font-semibold text-foreground truncate">{fileName}</p>
              </div>
            </div>
            <Button size="sm" variant="outline" className="rounded-lg gap-1.5 shrink-0" onClick={triggerDownload}>
              <Download className="w-3.5 h-3.5" />
              <span>Download {size ? formatBytes(size) : "APK"}</span>
            </Button>
          </div>
          <ArchivePreview url={url} fileName={fileName} />
        </div>
      )}
      {kind === "binary" && (
        <BinaryInspectorPreview
          url={url}
          fileName={fileName}
          size={size}
          mimeType={mimeType}
          onDownload={triggerDownload}
        />
      )}
    </div>
  );
}
