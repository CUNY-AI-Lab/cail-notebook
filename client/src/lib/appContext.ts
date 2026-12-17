import { createContext, useContext } from "react";
import type { ModelOption } from "../../../shared/types";

export interface AppState {
  /** The chosen model ID, or "" for the Gateway's default. */
  model: string;
  models: ModelOption[];
  defaultModel: string | null;
  setModel: (id: string) => void;
  /** Re-reads the allowance after something spent from it. */
  refreshQuota: () => void;
}

export const AppContext = createContext<AppState>({ model: "", models: [], defaultModel: null, setModel: () => undefined, refreshQuota: () => undefined });

export const useApp = () => useContext(AppContext);

/** The model to send with a request, if the person chose one. */
export function modelParam(model: string): { model?: string } {
  return model ? { model } : {};
}
