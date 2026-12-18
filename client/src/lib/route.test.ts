import { afterEach, describe, expect, it, vi } from "vitest";
import { listPath, navigate, notebookPath, parseRoute } from "./route";

afterEach(() => {
  vi.unstubAllGlobals();
  history.replaceState(null, "", "/notebook/");
});

describe("navigate", () => {
  it("starts the list at the top but leaves a notebook's scroll alone, since its panes scroll on their own", () => {
    const scrollTo = vi.fn();
    vi.stubGlobal("scrollTo", scrollTo);
    navigate(notebookPath("nb-1"));
    expect(parseRoute(location.pathname)).toEqual({ name: "notebook", id: "nb-1" });
    expect(scrollTo).not.toHaveBeenCalled();
    navigate(listPath());
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("without the View Transition API (jsdom, older browsers) a transition still changes the page and finishes", async () => {
    const arrive = vi.fn();
    const after = vi.fn();
    navigate(notebookPath("nb-2"), { transition: arrive, after });
    expect(parseRoute(location.pathname)).toEqual({ name: "notebook", id: "nb-2" });
    await Promise.resolve();
    expect(arrive).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("with the API, the arriving elements are named after the new page has rendered, inside the transition", async () => {
    const order: string[] = [];
    const onRoute = () => order.push(`route ${location.pathname}`);
    window.addEventListener("cail-notebook:navigate", onRoute);
    const doc = document as unknown as Record<string, unknown>;
    doc.startViewTransition = (update: () => void) => {
      order.push("start");
      update();
      return { finished: Promise.resolve() };
    };
    try {
      await new Promise<void>((resolve) => navigate(notebookPath("nb-3"), { transition: () => order.push("name arriving"), after: resolve }));
    } finally {
      delete doc.startViewTransition;
      window.removeEventListener("cail-notebook:navigate", onRoute);
    }
    expect(order).toEqual(["start", "route /notebook/n/nb-3", "name arriving"]);
  });
});
