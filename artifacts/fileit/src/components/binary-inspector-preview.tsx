import { useState, useEffect } from "react";
import { FileCode, Download, RefreshCw, AlertCircle, File as FileIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatBytes } from "@/lib/utils";

function detectMagicSignature(bytes: Uint8Array): string {
  const hex = Array.from(bytes.slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
    .join(" ");
  if (hex.startsWith("25 50 44 46")) return "PDF Document (%PDF)";
  if (hex.startsWith("50 4B 03 04")) return "ZIP / Office OpenXML / APK / EPUB Container";
  if (hex.startsWith("D0 CF 11 E0 A1 B1 1A E1")) return "Microsoft Compound Binary (OLE2 / Legacy Office)";
  if (hex.startsWith("89 50 4E 47")) return "PNG Image";
  if (hex.startsWith("FF D8 FF")) return "JPEG Image";
  if (hex.startsWith("47 49 46 38")) return "GIF Image";
  if (hex.startsWith("1F 8B")) return "GZIP Compressed Stream";
  if (hex.startsWith("37 7A BC AF")) return "7-Zip Archive";
  if (hex.startsWith("52 61 72 21")) return "RAR Archive";
  if (hex.startsWith("4D 5A")) return "Windows Executable / DLL (PE/MZ)";
  if (hex.startsWith("7F 45 4C 46")) return "Linux ELF Binary";
  if (hex.startsWith("00 61 73 6D")) return "WebAssembly Module (WASM)";
  if (hex.startsWith("7B 5C 72 74 66")) return "Rich Text Format (RTF)";
  return "Custom / Unrecognized Binary Stream";
}

function extractReadableStrings(bytes: Uint8Array, limit = 6000): string {
  let out = "";
  let run = "";
  for (let i = 0; i < Math.min(bytes.length, 262_144); i++) {
    const b = bytes[i];
    if (b >= 32 && b <= 126) {
      run += String.fromCharCode(b);
    } else {
      if (run.length >= 6) {
        out += run + "\n";
        if (out.length >= limit) break;
      }
      run = "";
    }
  }
  if (run.length >= 6 && out.length < limit) out += run;
  return out.trim();
}

export function BinaryInspectorPreview({
  url,
  fileName,
  size,
  mimeType,
  onDownload,
}: {
  url: string;
  fileName: string;
  size?: number;
  mimeType?: string;
  onDownload?: () => void;
}) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [signature, setSignature] = useState<string>("");
  const [magicHex, setMagicHex] = useState<string>("");
  const [stringsPreview, setStringsPreview] = useState<string>("");
  const [byteLength, setByteLength] = useState<number>(size || 0);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function inspect() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch(url, {
          signal: controller.signal,
          headers: { Range: "bytes=0-262143" },
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buffer = await res.arrayBuffer();
        if (cancelled) return;
        const bytes = new Uint8Array(buffer);
        setByteLength(size || bytes.length);
        setMagicHex(
          Array.from(bytes.slice(0, 16))
            .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
            .join(" "),
        );
        setSignature(detectMagicSignature(bytes));
        setStringsPreview(extractReadableStrings(bytes));
      } catch (err: any) {
        if (err?.name === "AbortError") return;
        if (!cancelled) setError(err?.message || "Could not inspect file header.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    inspect();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url, size, retryToken]);

  return (
    <div className="bg-card rounded-2xl border border-border overflow-hidden w-full">
      <div className="px-4 py-2.5 border-b border-border bg-secondary/30 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-secondary text-foreground flex items-center justify-center shrink-0">
            <FileIcon className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-foreground truncate">{fileName}</p>
            <p className="text-[11px] text-muted-foreground font-mono tabular-nums">
              {mimeType || "application/octet-stream"} · {formatBytes(byteLength)}
            </p>
          </div>
        </div>
        {onDownload ? (
          <Button size="sm" variant="outline" onClick={onDownload} className="h-8 rounded-lg gap-1.5 text-xs">
            <Download className="w-3.5 h-3.5" />
            Download
          </Button>
        ) : (
          <Button size="sm" variant="outline" asChild className="h-8 rounded-lg gap-1.5 text-xs">
            <a href={url} download={fileName}>
              <Download className="w-3.5 h-3.5" />
              Download
            </a>
          </Button>
        )}
      </div>

      <div className="p-5 space-y-4">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-12 gap-2 text-muted-foreground">
            <RefreshCw className="w-6 h-6 animate-spin text-primary" />
            <p className="text-xs">Inspecting file signature locally...</p>
          </div>
        ) : error ? (
          <div className="flex flex-col items-center justify-center py-12 gap-3 text-center">
            <AlertCircle className="w-7 h-7 text-destructive" />
            <p className="text-xs text-muted-foreground">{error}</p>
            <Button size="sm" variant="outline" onClick={() => setRetryToken((t) => t + 1)} className="rounded-lg gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Inspection
            </Button>
          </div>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="p-3 rounded-xl border border-border bg-muted/20">
                <p className="text-muted-foreground mb-1">Detected Format Signature</p>
                <p className="font-semibold text-foreground">{signature}</p>
              </div>
              <div className="p-3 rounded-xl border border-border bg-muted/20">
                <p className="text-muted-foreground mb-1">Header Bytes (First 16)</p>
                <p className="font-mono text-foreground break-all tabular-nums">{magicHex || "—"}</p>
              </div>
            </div>

            {stringsPreview && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                  <FileCode className="w-3.5 h-3.5" />
                  <span>Extracted readable strings (first 256 KB)</span>
                </div>
                <pre className="p-3 rounded-xl border border-border bg-background text-xs font-mono text-foreground/90 max-h-72 overflow-auto whitespace-pre-wrap break-words">
                  {stringsPreview}
                </pre>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
