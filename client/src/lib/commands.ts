// What "Go to…" (the command palette) can do, gathered from whatever is on screen: the list and the
// notebook register their notebooks, a notebook its sources and actions, the Studio its study aids.
// A provider is asked for its commands each time the palette opens, so they are always current.
import { useEffect, useRef } from "react";
import type { IconName } from "../components/Icon";

export interface Command {
  id: string;
  label: string;
  /** What kind of thing it is, shown beside the label and read after it. */
  group: "Notebook" | "Source" | "Study aid" | "Action";
  icon: IconName;
  /** Runs once the palette has closed. */
  run: () => void;
}

type Provider = () => Command[];
/** One provider per part of the screen, by name; the latest render of that part wins. */
const providers = new Map<string, { owner: object; provide: Provider }>();
// Bumped after each commit of a provider, so an open palette shows what is on screen now.
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  for (const l of listeners) l();
};
export function subscribeCommands(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const commandsVersion = () => version;

export function useCommands(name: string, provide: Provider): void {
  const owner = useRef({}).current;
  // Kept current from render itself (idempotent: the same name is overwritten each time), so the
  // palette never reads a closure older than what is on screen, even before effects have run.
  providers.set(name, { owner, provide });
  useEffect(() => {
    providers.set(name, { owner, provide });
    changed();
  });
  useEffect(
    () => () => {
      if (providers.get(name)?.owner === owner) providers.delete(name);
      changed();
    },
    [name, owner],
  );
}

/** Every command on offer now, without duplicates (the first provider to name an id wins). */
export function collectCommands(): Command[] {
  const seen = new Set<string>();
  const out: Command[] = [];
  for (const p of providers.values()) {
    for (const c of p.provide()) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      out.push(c);
    }
  }
  return out;
}

/**
 * Commands made from what was typed, offered only when nothing else matches (such as "Find “…” in
 * sources"). One per part of the screen, by name, like the providers above.
 */
type QueryProvider = (query: string) => Command[];
const queryProviders = new Map<string, { owner: object; provide: QueryProvider }>();

export function useQueryCommands(name: string, provide: QueryProvider): void {
  const owner = useRef({}).current;
  queryProviders.set(name, { owner, provide });
  useEffect(
    () => () => {
      if (queryProviders.get(name)?.owner === owner) queryProviders.delete(name);
    },
    [name, owner],
  );
}

export function collectQueryCommands(query: string): Command[] {
  const text = query.trim();
  if (text.length < 2) return [];
  return [...queryProviders.values()].flatMap((p) => p.provide(text));
}

/** Commands whose label (or kind) contains every word typed, in any order. */
export function filterCommands(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  if (!words.length) return commands;
  return commands.filter((c) => {
    const text = `${c.label} ${c.group}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}
