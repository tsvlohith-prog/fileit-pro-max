import * as React from "react";
import type { ToastActionElement, ToastProps } from "@/components/ui/toast";

export type IslandFeedbackTone = "success" | "info" | "error";

export interface IslandFeedbackEvent {
  id: string;
  title: string;
  description?: string;
  tone: IslandFeedbackTone;
  durationMs: number;
  createdAt: number;
}

type ToastInput = Omit<ToastProps, "id"> & {
  title?: React.ReactNode;
  description?: React.ReactNode;
  action?: ToastActionElement;
  tone?: IslandFeedbackTone;
  durationMs?: number;
};

let counter = 0;
function nextId(): string {
  counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
  return `island_fb_${Date.now()}_${counter}`;
}

function extractText(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractText).join(" ");
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    return extractText(props?.children);
  }
  return "";
}

function stripLeadingEmoji(text: string): string {
  return text.replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, "").trim();
}

const SUPPRESSED_PATTERNS = [
  /^island minimized/i,
  /^island restored/i,
];

const SUCCESS_PATTERNS = [
  /\b(saved|copied|created|linked|synced|sent|beamed|updated|complete|completed|enabled|applied|staged|unlocked|moved|deleted|downloaded|joined|decrypted|ready|added)\b/i,
];

function inferTone(props: ToastInput, title: string, description: string): IslandFeedbackTone {
  if (props.tone) return props.tone;
  if (props.variant === "destructive") return "error";
  const combined = `${title} ${description}`;
  if (/\b(failed|error|denied|invalid|incorrect|blocked|incomplete|expired|unable|could not)\b/i.test(combined)) {
    return "error";
  }
  if (SUCCESS_PATTERNS.some((re) => re.test(combined))) {
    return "success";
  }
  return "info";
}

type FeedbackListener = (event: IslandFeedbackEvent | null) => void;

let currentFeedback: IslandFeedbackEvent | null = null;
const feedbackListeners = new Set<FeedbackListener>();

function notifyListeners() {
  feedbackListeners.forEach((listener) => listener(currentFeedback));
}

export function emitIslandFeedback(input: {
  title: string;
  description?: string;
  tone?: IslandFeedbackTone;
  durationMs?: number;
}): IslandFeedbackEvent | null {
  const cleanTitle = stripLeadingEmoji(input.title.trim());
  const cleanDesc = input.description ? stripLeadingEmoji(input.description.trim()) : undefined;

  if (!cleanTitle && !cleanDesc) return null;
  if (SUPPRESSED_PATTERNS.some((re) => re.test(cleanTitle))) {
    return null;
  }

  const now = Date.now();
  // Deduplicate rapid identical pulses within 350ms
  if (
    currentFeedback &&
    currentFeedback.title === cleanTitle &&
    currentFeedback.description === cleanDesc &&
    now - currentFeedback.createdAt < 350
  ) {
    return currentFeedback;
  }

  const tone = input.tone ?? "info";
  const durationMs = input.durationMs ?? (tone === "error" ? 4200 : 2600);

  const event: IslandFeedbackEvent = {
    id: nextId(),
    title: cleanTitle || cleanDesc || "Updated",
    description: cleanTitle ? cleanDesc : undefined,
    tone,
    durationMs,
    createdAt: now,
  };

  currentFeedback = event;
  notifyListeners();
  return event;
}

export function dismissIslandFeedback(id?: string) {
  if (!currentFeedback) return;
  if (id && currentFeedback.id !== id) return;
  currentFeedback = null;
  notifyListeners();
}

export function subscribeIslandFeedback(listener: FeedbackListener): () => void {
  feedbackListeners.add(listener);
  return () => {
    feedbackListeners.delete(listener);
  };
}

export function useIslandFeedback() {
  const [activePulse, setActivePulse] = React.useState<IslandFeedbackEvent | null>(currentFeedback);

  React.useEffect(() => {
    setActivePulse(currentFeedback);
    return subscribeIslandFeedback(setActivePulse);
  }, []);

  return {
    activePulse,
    emitFeedback: emitIslandFeedback,
    dismissPulse: dismissIslandFeedback,
  };
}

/**
 * Backward-compatible hook/emitter: routes all app feedback exclusively to
 * Fileit Island instead of rendering floating corner toast popups.
 */
function toast(props: ToastInput) {
  const rawTitle = extractText(props.title);
  const rawDesc = extractText(props.description);
  const tone = inferTone(props, rawTitle, rawDesc);

  const emitted = emitIslandFeedback({
    title: rawTitle || rawDesc,
    description: rawTitle ? rawDesc || undefined : undefined,
    tone,
    durationMs: props.durationMs,
  });

  const id = emitted?.id ?? nextId();
  return {
    id,
    dismiss: () => dismissIslandFeedback(id),
    update: (next: Partial<ToastInput>) => {
      const nextTitle = extractText(next.title) || rawTitle;
      const nextDesc = extractText(next.description) || rawDesc;
      emitIslandFeedback({
        title: nextTitle,
        description: nextDesc || undefined,
        tone: inferTone({ ...props, ...next }, nextTitle, nextDesc),
        durationMs: next.durationMs ?? props.durationMs,
      });
    },
  };
}

function useToast() {
  return {
    toasts: [] as never[],
    toast,
    dismiss: (toastId?: string) => dismissIslandFeedback(toastId),
  };
}

export { useToast, toast };
