import { RotateCcw, X, CheckCircle2, AlertCircle, Loader2, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useUploadQueue } from "@/components/upload-queue-context";
import { formatBytes } from "@/lib/utils";
import { inspectFileType } from "@/lib/file-type-helpers";

interface UploadQueuePanelProps {
  scope: "vault" | "room";
  roomId?: string;
  className?: string;
}

export function UploadQueuePanel({ scope, roomId, className = "" }: UploadQueuePanelProps) {
  const { items, retryItem, dismissItem, clearCompleted } = useUploadQueue();

  const scopedItems = items.filter((item) => {
    if (item.scope !== scope) return false;
    if (scope === "room" && roomId && item.roomId !== roomId) return false;
    return true;
  });

  if (scopedItems.length === 0) return null;

  const uploadingCount = scopedItems.filter((i) => i.status === "uploading" || i.status === "queued").length;
  const failedCount = scopedItems.filter((i) => i.status === "failed").length;
  const completedCount = scopedItems.filter((i) => i.status === "completed").length;

  return (
    <section
      aria-label="Upload Queue"
      className={`rounded-xl border border-border bg-card overflow-hidden ${className}`}
    >
      <div className="px-4 py-2.5 border-b border-border flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-xs text-muted-foreground min-w-0 font-mono tabular-nums">
          <span className="font-sans font-semibold text-foreground whitespace-nowrap">
            Upload Queue
          </span>
          <span aria-hidden="true">·</span>
          <span>{scopedItems.length} total</span>
          {uploadingCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-primary">{uploadingCount} active</span>
            </>
          )}
          {failedCount > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-destructive font-medium">{failedCount} failed</span>
            </>
          )}
        </div>

        {completedCount > 0 && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => clearCompleted(scope, roomId)}
            className="h-7 px-2.5 text-xs text-muted-foreground hover:text-foreground whitespace-nowrap shrink-0"
          >
            Clear completed
          </Button>
        )}
      </div>

      <ul className="divide-y divide-border max-h-64 overflow-y-auto">
        {scopedItems.map((item) => {
          const meta = inspectFileType(item.name, item.mimeType);
          return (
            <li
              key={item.id}
              className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-4"
            >
              <div className="flex items-center gap-2.5 min-w-0 flex-1">
                <div className="shrink-0" aria-hidden="true">
                  {item.status === "completed" ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : item.status === "failed" ? (
                    <AlertCircle className="w-4 h-4 text-destructive" />
                  ) : item.status === "uploading" ? (
                    <Loader2 className="w-4 h-4 text-primary animate-spin" />
                  ) : (
                    <Clock className="w-4 h-4 text-muted-foreground" />
                  )}
                </div>

                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground truncate" title={item.name}>
                    {item.name}
                  </p>
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground font-mono tabular-nums flex-wrap">
                    <span>{meta.extension}</span>
                    <span aria-hidden="true">·</span>
                    <span>{formatBytes(item.size)}</span>
                    <span aria-hidden="true">·</span>
                    {item.status === "uploading" && (
                      <span className="text-primary font-medium">Uploading {item.progress}%</span>
                    )}
                    {item.status === "queued" && <span>Queued</span>}
                    {item.status === "completed" && (
                      <span className="text-emerald-600 dark:text-emerald-400 font-medium">Uploaded</span>
                    )}
                    {item.status === "failed" && (
                      <span className="text-destructive font-medium font-sans">
                        Failed{item.errorMessage ? ` · ${item.errorMessage}` : ""}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {(item.status === "uploading" || item.status === "queued") && (
                <div className="w-full sm:w-32 h-1.5 rounded-full bg-secondary overflow-hidden shrink-0">
                  <div
                    className="h-full bg-primary origin-left transition-transform duration-150 ease-out"
                    style={{ transform: `scaleX(${Math.max(0.03, item.progress / 100)})` }}
                  />
                </div>
              )}

              <div className="flex items-center gap-1.5 shrink-0 self-end sm:self-center">
                {item.status === "failed" && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => retryItem(item.id)}
                    className="h-7 px-2.5 text-xs font-medium border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive gap-1.5 whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Retry
                  </Button>
                )}

                {item.status !== "uploading" && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => dismissItem(item.id)}
                    className="h-7 w-7 text-muted-foreground hover:text-foreground"
                    title="Dismiss item"
                    aria-label={`Dismiss ${item.name}`}
                  >
                    <X className="w-3.5 h-3.5" />
                  </Button>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
