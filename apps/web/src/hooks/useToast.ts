import { createContext, useContext } from "react";
import type { ToastAction, ToastTone } from "../components/Toast";

export interface ToastApi {
  success: (message: string) => number;
  error: (message: string) => number;
  info: (message: string) => number;
  // durationMs: null keeps it until dismissed.
  // actions: buttons like View or Undo, e.g. show("Moved to Osprey", { actions: [{ label: "Undo", onClick }] }).
  show: (
    message: string,
    options?: { tone?: ToastTone; durationMs?: number | null; actions?: ToastAction[] },
  ) => number;
  dismiss: (id: number) => void;
  /** Changes a shown toast's words in place, for progress ("Sending 12 of 40"). */
  update?: (id: number, message: string) => void;
}

// Provided by components/ToastProvider.tsx.
export const ToastContext = createContext<ToastApi | null>(null);

/** `const toast = useToast(); toast.success("Saved"); toast.error("Couldn't save")` */
export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used within ToastProvider");
  return ctx;
}
