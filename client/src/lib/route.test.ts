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
});
