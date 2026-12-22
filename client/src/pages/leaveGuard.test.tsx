// Leaving a notebook while files are still being added: the browser asks on closing, the page asks on its own links.
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { NotebookView } from "./NotebookView";

// jsdom has no CSS.escape; the way back to the list uses it a frame later.
globalThis.CSS ??= { escape: (value: string) => value } as typeof CSS;

const now = Date.now();
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { "content-type": "application/json" } });
const closing = () => {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

afterEach(() => vi.unstubAllGlobals());

it("asks before leaving only while a file is being added", async () => {
  history.replaceState(null, "", "/notebook/n/nb-1");
  let finish: (r: Response) => void = () => undefined;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === "POST") return new Promise<Response>((r) => (finish = r));
    if (url.endsWith("/notes")) return json({ notes: [] });
    if (url.endsWith("/artifacts")) return json({ artifacts: [] });
    return json({ notebook: { id: "nb-1", title: "N", source_count: 0, passage_count: 0, stored_bytes: 0, created_at: now, last_active_at: now, delete_after: now + 170 * 86_400_000 }, sources: [], threads: [], notebooks: [], limits: { notebooks: 25, sources: 50, retention_days: 400, retention_warn_days: 30, stored_bytes: 0 } });
  }));
  render(<NotebookView id="nb-1" />);
  await userEvent.click(await screen.findByRole("button", { name: "Add source" }));
  expect(closing()).toBe(false);
  await userEvent.upload(screen.getByLabelText("Files"), new File(["Some text."], "a.txt", { type: "text/plain" }));
  await waitFor(() => expect(closing()).toBe(true));

  await userEvent.click(screen.getByRole("link", { name: "All notebooks" }));
  expect(location.pathname).toBe("/notebook/n/nb-1");
  await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(location.pathname).toBe("/notebook/n/nb-1");
  await userEvent.click(screen.getByRole("link", { name: "All notebooks" }));
  await userEvent.click(screen.getByRole("button", { name: "Leave and stop adding" }));
  expect(location.pathname).toBe("/notebook/");
  finish(json({ source: { id: "s1", n: 1 } }));
});
