import { useState, useEffect, useMemo } from "react";
import {
  FileArchive,
  Folder,
  FileText,
  Download,
  RefreshCw,
  AlertCircle,
  Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBytes } from "@/lib/utils";

interface TarEntry {
  name: string;
  size: number;
  isDir: boolean;
  data: Uint8Array;
}

function parseTarBuffer(buffer: ArrayBuffer): TarEntry[] {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder("utf-8", { fatal: false });
  const entries: TarEntry[] = [];
  let offset = 0;

  while (offset + 512 <= bytes.length) {
    // Check for two empty blocks marking end of TAR archive
    let isZero = true;
    for (let i = 0; i < 512; i++) {
      if (bytes[offset + i] !== 0) {
        isZero = false;
        break;
      }
    }
    if (isZero) break;

    const rawName = decoder.decode(bytes.subarray(offset, offset + 100)).replace(/\0.*$/, "");
    const prefix = decoder.decode(bytes.subarray(offset + 345, offset + 500)).replace(/\0.*$/, "");
    const fullName = prefix ? `${prefix}/${rawName}` : rawName;

    const sizeStr = decoder.decode(bytes.subarray(offset + 124, offset + 136)).replace(/\0.*$/, "").trim();
    const size = parseInt(sizeStr, 8) || 0;
    const typeFlag = String.fromCharCode(bytes[offset + 156]);
    const isDir = typeFlag === "5" || fullName.endsWith("/");

    const dataStart = offset + 512;
    const dataEnd = Math.min(bytes.length, dataStart + size);
    const data = isDir ? new Uint8Array(0) : bytes.slice(dataStart, dataEnd);

    if (fullName) {
      entries.push({ name: fullName, size, isDir, data });
    }

    const paddedSize = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedSize;
  }

  return entries;
}

async function gunzipBuffer(buffer: ArrayBuffer): Promise<ArrayBuffer> {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("Your browser does not support native gzip decompression.");
  }
  const ds = new DecompressionStream("gzip");
  const stream = new Blob([buffer]).stream().pipeThrough(ds);
  return await new Response(stream).arrayBuffer();
}

export function TarGzipPreview({ url, fileName }: { url: string; fileName: string }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<TarEntry[]>([]);
  const [singleText, setSingleText] = useState<string | null>(null);
  const [selected, setSelected] = useState<TarEntry | null>(null);
  const [query, setQuery] = useState("");
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    async function load() {
      setLoading(true);
      setError(null);
      setEntries([]);
      setSingleText(null);
      setSelected(null);

      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error(`Failed to fetch archive (HTTP ${res.status})`);
        let buffer = await res.arrayBuffer();
        if (cancelled) return;

        const lower = fileName.toLowerCase();
        const sig = new Uint8Array(buffer.slice(0, 2));
        const isGzip = sig[0] === 0x1f && sig[1] === 0x8b;

        if (isGzip || lower.endsWith(".gz") || lower.endsWith(".tgz")) {
          buffer = await gunzipBuffer(buffer);
          if (cancelled) return;
        }

        const isTar = lower.endsWith(".tar") || lower.endsWith(".tar.gz") || lower.endsWith(".tgz");
        const parsedEntries = parseTarBuffer(buffer);

        if (parsedEntries.length > 0 && (isTar || parsedEntries.some((e) => e.name.length > 0))) {
          setEntries(parsedEntries);
        } else {
          const decoded = new TextDecoder("utf-8", { fatal: false }).decode(buffer.slice(0, 250_000));
          setSingleText(decoded);
        }
      } catch (err: any) {
        if (err?.name === "AbortError") return;
        if (!cancelled) setError(err?.message || "Could not decompress archive.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [url, fileName, retryToken]);

  const filteredEntries = useMemo(() => {
    if (!query.trim()) return entries;
    const q = query.toLowerCase();
    return entries.filter((e) => e.name.toLowerCase().includes(q));
  }, [entries, query]);

  const selectedText = useMemo(() => {
    if (!selected || selected.isDir) return null;
    const sample = selected.data.slice(0, 200_000);
    return new TextDecoder("utf-8", { fatal: false }).decode(sample);
  }, [selected]);

  return (
    <div className="bg-card rounded-2xl border border-border overflow-hidden flex flex-col w-full">
      <div className="px-4 py-2.5 border-b border-border bg-secondary/30 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
            <FileArchive className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold text-foreground truncate">{fileName}</p>
            <p className="text-[11px] text-muted-foreground font-mono tabular-nums">
              {entries.length > 0 ? `${entries.length} entries` : "Compressed stream"} · Client-side archive reader
            </p>
          </div>
        </div>

        {entries.length > 0 && (
          <div className="relative w-44">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter entries..."
              className="h-8 pl-8 text-xs rounded-lg"
            />
          </div>
        )}
      </div>

      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 gap-3 text-muted-foreground">
          <RefreshCw className="w-7 h-7 animate-spin text-primary" />
          <p className="text-xs font-medium">Decompressing archive in browser...</p>
        </div>
      ) : error ? (
        <div className="flex flex-col items-center justify-center py-16 gap-3 text-center px-6">
          <AlertCircle className="w-8 h-8 text-destructive" />
          <p className="text-sm font-semibold text-foreground">Could not read archive</p>
          <p className="text-xs text-muted-foreground max-w-md">{error}</p>
          <div className="flex gap-2 pt-2">
            <Button size="sm" variant="outline" onClick={() => setRetryToken((t) => t + 1)} className="rounded-lg gap-1.5">
              <RefreshCw className="w-3.5 h-3.5" />
              Retry
            </Button>
            <Button size="sm" asChild className="rounded-lg">
              <a href={url} download={fileName}>
                <Download className="w-3.5 h-3.5 mr-1.5" />
                Download
              </a>
            </Button>
          </div>
        </div>
      ) : singleText !== null ? (
        <pre className="p-4 text-xs font-mono overflow-auto max-h-[65vh] whitespace-pre-wrap break-words text-foreground">
          {singleText}
        </pre>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-12 min-h-[380px] max-h-[68vh]">
          <div className="md:col-span-5 border-b md:border-b-0 md:border-r border-border overflow-y-auto divide-y divide-border/60">
            {filteredEntries.map((entry) => (
              <button
                key={entry.name}
                type="button"
                onClick={() => !entry.isDir && setSelected(entry)}
                className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-left text-xs transition-colors ${
                  selected?.name === entry.name
                    ? "bg-primary/10 text-primary font-medium"
                    : "hover:bg-secondary/60 text-foreground"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {entry.isDir ? (
                    <Folder className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-muted-foreground shrink-0" />
                  )}
                  <span className="truncate font-mono">{entry.name}</span>
                </div>
                {!entry.isDir && (
                  <span className="text-[11px] font-mono tabular-nums text-muted-foreground shrink-0">
                    {formatBytes(entry.size)}
                  </span>
                )}
              </button>
            ))}
          </div>

          <div className="md:col-span-7 overflow-auto p-4 bg-muted/20">
            {selected && selectedText !== null ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2 pb-2 border-b border-border text-xs">
                  <span className="font-mono font-medium truncate">{selected.name}</span>
                  <span className="font-mono tabular-nums text-muted-foreground shrink-0">
                    {formatBytes(selected.size)}
                  </span>
                </div>
                <pre className="text-xs font-mono whitespace-pre-wrap break-words text-foreground">
                  {selectedText}
                </pre>
              </div>
            ) : (
              <div className="h-full flex items-center justify-center text-xs text-muted-foreground py-12">
                Select any file on the left to inspect its contents in-browser.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
