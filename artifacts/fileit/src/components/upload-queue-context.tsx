import React, { createContext, useContext, useState, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetFileStatsQueryKey } from "@workspace/api-client-react";
import { uploadFileToStorage, resolveClientMimeType } from "@/lib/storage";
import { useToast } from "@/hooks/use-toast";

export type UploadItemStatus = "queued" | "uploading" | "completed" | "failed";

export interface VaultEnqueueOptions {
  expiresAt?: string;
  onFileSuccess?: (fileName: string) => void;
  onAllSettled?: (result: { succeeded: number; failed: number }) => void;
}

export interface UploadQueueItem {
  id: string;
  file: File;
  name: string;
  size: number;
  mimeType: string;
  scope: "vault" | "room";
  folderId?: string;
  expiresAt?: string;
  roomId?: string;
  roomToken?: string;
  status: UploadItemStatus;
  progress: number;
  errorMessage?: string;
  attempts: number;
  createdAt: number;
}

interface UploadQueueContextValue {
  items: UploadQueueItem[];
  isAnyUploading: boolean;
  enqueueVaultFiles: (
    files: FileList | File[],
    folderId?: string,
    options?: VaultEnqueueOptions,
  ) => Promise<void>;
  enqueueRoomFiles: (
    files: FileList | File[],
    roomId: string,
    roomToken: string,
    onFileUploaded?: (fileName: string) => void,
  ) => Promise<{ succeeded: number; failed: number }>;
  retryItem: (id: string) => Promise<void>;
  dismissItem: (id: string) => void;
  clearCompleted: (scope?: "vault" | "room", roomId?: string) => void;
}

const UploadQueueContext = createContext<UploadQueueContextValue | null>(null);

let queueSeq = 0;
function nextQueueId() {
  queueSeq += 1;
  return `uq_${Date.now()}_${queueSeq}`;
}

export function UploadQueueProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<UploadQueueItem[]>([]);
  const itemsRef = useRef<UploadQueueItem[]>([]);
  const roomCallbacksRef = useRef<Map<string, (fileName: string) => void>>(new Map());
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const updateItems = useCallback((updater: (prev: UploadQueueItem[]) => UploadQueueItem[]) => {
    setItems((prev) => {
      const next = updater(prev);
      itemsRef.current = next;
      return next;
    });
  }, []);

  const patchItem = useCallback(
    (id: string, patch: Partial<UploadQueueItem>) => {
      updateItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
    },
    [updateItems],
  );

  const executeUploadItem = useCallback(
    async (item: UploadQueueItem): Promise<boolean> => {
      patchItem(item.id, {
        status: "uploading",
        progress: 2,
        errorMessage: undefined,
        attempts: item.attempts + 1,
      });

      try {
        const { storagePath, shareToken, mimeType } = await uploadFileToStorage(item.file, {
          onProgress: (percent) => {
            patchItem(item.id, { progress: percent, status: "uploading" });
          },
        });

        if (item.scope === "room" && item.roomId && item.roomToken) {
          const res = await fetch(`/api/rooms/${item.roomId}/files`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-room-token": item.roomToken,
            },
            body: JSON.stringify({
              originalName: item.name,
              size: item.size,
              mimeType,
              storagePath,
              shareToken,
            }),
          });

          if (!res.ok) {
            const errJson = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
            throw new Error(errJson.error || `Failed to register file in room (HTTP ${res.status})`);
          }

          roomCallbacksRef.current.get(item.id)?.(item.name);
        } else {
          const res = await fetch("/api/files", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              originalName: item.name,
              size: item.size,
              mimeType,
              storagePath,
              shareToken,
              folderId: item.folderId || undefined,
              expiresAt: item.expiresAt || undefined,
            }),
          });

          if (!res.ok) {
            const errJson = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
            throw new Error(errJson.error || `Failed to save file record (HTTP ${res.status})`);
          }

          queryClient.invalidateQueries({ queryKey: ["/api/files"] });
          queryClient.invalidateQueries({ queryKey: ["/api/folders"] });
          queryClient.invalidateQueries({ queryKey: getGetFileStatsQueryKey() });
        }

        patchItem(item.id, { status: "completed", progress: 100, errorMessage: undefined });
        return true;
      } catch (err: unknown) {
        const message =
          err instanceof Error && err.message
            ? err.message
            : "Upload failed due to a connection or storage error.";
        patchItem(item.id, {
          status: "failed",
          progress: 0,
          errorMessage: message,
        });
        return false;
      }
    },
    [patchItem, queryClient],
  );

  const enqueueVaultFiles = useCallback(
    async (fileList: FileList | File[], folderId?: string, options?: VaultEnqueueOptions) => {
      const files = Array.from(fileList);
      if (files.length === 0) return;

      const newItems: UploadQueueItem[] = files.map((file) => ({
        id: nextQueueId(),
        file,
        name: file.name,
        size: file.size,
        mimeType: resolveClientMimeType(file.name, file.type),
        scope: "vault",
        folderId,
        expiresAt: options?.expiresAt,
        status: "queued",
        progress: 0,
        attempts: 0,
        createdAt: Date.now(),
      }));

      updateItems((prev) => [...newItems, ...prev]);

      let succeeded = 0;
      let failed = 0;
      for (const item of newItems) {
        const ok = await executeUploadItem(item);
        if (ok) {
          succeeded++;
          options?.onFileSuccess?.(item.name);
        } else {
          failed++;
        }
      }

      options?.onAllSettled?.({ succeeded, failed });

      if (failed === 0 && succeeded > 0) {
        toast({
          title: succeeded === 1 ? "File uploaded" : `${succeeded} files uploaded`,
          description: succeeded === 1 ? newItems[0].name : "All files are ready in your vault.",
        });
      } else if (failed > 0) {
        toast({
          variant: "destructive",
          title: succeeded > 0 ? `${failed} upload(s) failed` : "Upload failed",
          description: "Use Retry next to the failed file in the upload queue.",
        });
      }
    },
    [executeUploadItem, toast, updateItems],
  );

  const enqueueRoomFiles = useCallback(
    async (
      fileList: FileList | File[],
      roomId: string,
      roomToken: string,
      onFileUploaded?: (fileName: string) => void,
    ) => {
      const files = Array.from(fileList);
      if (files.length === 0) return { succeeded: 0, failed: 0 };

      const newItems: UploadQueueItem[] = files.map((file) => ({
        id: nextQueueId(),
        file,
        name: file.name,
        size: file.size,
        mimeType: resolveClientMimeType(file.name, file.type),
        scope: "room",
        roomId,
        roomToken,
        status: "queued",
        progress: 0,
        attempts: 0,
        createdAt: Date.now(),
      }));

      if (onFileUploaded) {
        newItems.forEach((it) => roomCallbacksRef.current.set(it.id, onFileUploaded));
      }

      updateItems((prev) => [...newItems, ...prev]);

      let succeeded = 0;
      let failed = 0;
      for (const item of newItems) {
        const ok = await executeUploadItem(item);
        if (ok) succeeded++;
        else failed++;
      }

      if (failed === 0 && succeeded > 0) {
        toast({
          title: succeeded === 1 ? "File stored in room" : `${succeeded} files stored in room`,
          description: succeeded === 1 ? newItems[0].name : "All items added to room vault.",
        });
      } else if (failed > 0) {
        toast({
          variant: "destructive",
          title: succeeded > 0 ? `${failed} room upload(s) failed` : "Room upload failed",
          description: "Use Retry on the failed item below.",
        });
      }

      return { succeeded, failed };
    },
    [executeUploadItem, toast, updateItems],
  );

  const retryItem = useCallback(
    async (id: string) => {
      const target = itemsRef.current.find((it) => it.id === id);
      if (!target || target.status === "uploading") return;

      const ok = await executeUploadItem(target);
      if (ok) {
        toast({ title: "Retry succeeded", description: target.name });
      } else {
        toast({
          variant: "destructive",
          title: "Retry failed",
          description: `Could not upload ${target.name}.`,
        });
      }
    },
    [executeUploadItem, toast],
  );

  const dismissItem = useCallback(
    (id: string) => {
      roomCallbacksRef.current.delete(id);
      updateItems((prev) => prev.filter((it) => it.id !== id));
    },
    [updateItems],
  );

  const clearCompleted = useCallback(
    (scope?: "vault" | "room", roomId?: string) => {
      updateItems((prev) =>
        prev.filter((it) => {
          if (it.status !== "completed") return true;
          if (scope && it.scope !== scope) return true;
          if (roomId && it.roomId !== roomId) return true;
          roomCallbacksRef.current.delete(it.id);
          return false;
        }),
      );
    },
    [updateItems],
  );

  const isAnyUploading = items.some((it) => it.status === "uploading" || it.status === "queued");

  return (
    <UploadQueueContext.Provider
      value={{
        items,
        isAnyUploading,
        enqueueVaultFiles,
        enqueueRoomFiles,
        retryItem,
        dismissItem,
        clearCompleted,
      }}
    >
      {children}
    </UploadQueueContext.Provider>
  );
}

export function useUploadQueue() {
  const ctx = useContext(UploadQueueContext);
  if (!ctx) {
    throw new Error("useUploadQueue must be used within UploadQueueProvider");
  }
  return ctx;
}
