// The route change between the list and a notebook as a same-document view transition: the
// notebook's tile becomes the conversation pane and its title becomes the page title, then back.
// Names are given to the two pairs only for the length of the transition. Browsers without the
// API, and reduced motion, just change the page (lib/motion viewTransition).
import { navigate } from "./route";

const PAGE = "nb-page";
const TITLE = "nb-title";

function name(element: Element | null | undefined, value: string) {
  if (element instanceof HTMLElement) element.style.setProperty("view-transition-name", value);
}
function unname(...elements: Array<Element | null | undefined>) {
  for (const element of elements) if (element instanceof HTMLElement) element.style.removeProperty("view-transition-name");
}

/**
 * Moves focus once the new page has rendered (the next frame, with or without a transition), unless
 * the person has already put it somewhere on the new page: the old page's element is gone by then,
 * so focus is on the body unless they moved it.
 */
function focusSoon(find: () => Element | null) {
  const run = () => {
    const active = document.activeElement;
    if (active && active !== document.body && active.isConnected) return;
    const target = find();
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  };
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 0);
}

/** From a tile on the list to the notebook; focus goes to the notebook's title. */
export function openNotebook(path: string, tile: Element | null, title: Element | null): void {
  name(tile, PAGE);
  name(title, TITLE);
  let page: Element | null = null;
  let heading: Element | null = null;
  navigate(path, {
    transition: () => {
      unname(tile, title);
      page = document.querySelector(".pane-conversation");
      heading = document.querySelector(".notebook-heading");
      name(page, PAGE);
      name(heading, TITLE);
    },
    after: () => {
      unname(page, heading);
      focusSoon(() => document.querySelector(".notebook-heading"));
    },
  });
}

/** From the notebook back to its tile on the list; focus goes back to the tile. */
export function backToList(path: string, id: string): void {
  const page = document.querySelector(".pane-conversation");
  const heading = document.querySelector(".notebook-heading");
  name(page, PAGE);
  name(heading, TITLE);
  let tile: Element | null = null;
  let title: Element | null = null;
  navigate(path, {
    stay: () => unname(page, heading),
    transition: () => {
      unname(page, heading);
      tile = document.querySelector(`[data-notebook="${CSS.escape(id)}"]`);
      title = tile?.querySelector(".notebook-title") ?? null;
      name(tile, PAGE);
      name(title, TITLE);
    },
    after: () => {
      unname(tile, title);
      focusSoon(() => document.querySelector(`[data-notebook="${CSS.escape(id)}"] .notebook-link`));
    },
  });
}
