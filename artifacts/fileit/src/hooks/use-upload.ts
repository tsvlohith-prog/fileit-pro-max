import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useCreateFile, getGetFileStatsQueryKey } from "@workspace/api-client-react";
import { useToast } from "@/hooks/use-toast";
import { uploadFileToStorage } from "@/lib/storage";

export function useUpload() {
  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const createFile = useCreateFile();

  const uploadFile = async (file: File, folderId?: string, expiresAt?: string) => {
    setIsUploading(true);
    setProgress(2);

    try {
      const { storagePath, shareToken, mimeType } = await uploadFileToStorage(file, {
        onProgress: (pct) => setProgress(pct),
      });

      setProgress(100);

      // Register the file metadata in the database with canonical MIME type
      const newFile = await createFile.mutateAsync({
        data: {
          originalName: file.name,
          size: file.size,
          mimeType,
          storagePath,
          shareToken,
          folderId: folderId || undefined,
          expiresAt: expiresAt || undefined,
        },
      });

      queryClient.invalidateQueries({ queryKey: ["/api/files"] });
      queryClient.invalidateQueries({ queryKey: getGetFileStatsQueryKey() });

      toast({
        title: "File uploaded",
        description: file.name,
      });

      setIsUploading(false);
      return newFile;
    } catch (error: unknown) {
      setIsUploading(false);
      setProgress(0);
      const msg =
        error instanceof Error ? error.message : "Something went wrong during upload.";
      toast({
        variant: "destructive",
        title: "Upload failed",
        description: msg,
      });
      throw error;
    }
  };

  return { uploadFile, isUploading, progress };
}
