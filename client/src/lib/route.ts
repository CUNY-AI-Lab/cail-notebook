// Client-side routes under /notebook/: the list ("/notebook/"), a notebook ("/notebook/n/<id>")
// and an emailed invitation ("/notebook/join?code=<secret>"). History API only; the Worker serves
// index.html for all of them.
import { useEffect, useState } from "react";
import { BASE } from "../api/client";
import { viewTransition } from "./motion";

export type Route = { name: "list" } | { name: "notebook"; id: string } | { name: "join" };

export function parseRoute(pathname: string): Route {
  if (new RegExp(`^${BASE}/join/?$`, "u").test(pathname)) return { name: "join" };
  const match = new RegExp(`^${BASE}/n/([^/]+)/?$`, "u").exec(pathname);
  if (match?.[1]) return { name: "notebook", id: decodeURIComponent(match[1]) };
  return { name: "list" };
}

export const notebookPath = (id: string) => `${BASE}/n/${encodeURIComponent(id)}`;
export const listPath = () => `${BASE}/`;

const ROUTE_EVENT = "cail-notebook:navigate";

export interface NavigateOptions {
  /**
   * Makes the change a view transition (where the browser has them and motion is allowed). Runs
   * just after the new page has rendered, inside the transition: name the arriving elements here.
   */
  transition?: () => void;
  /** Runs when the transition has finished (or at once without one). */
  after?: () => void;
  /** Runs instead when the person chooses to stay on the page. */
  stay?: () => void;
}

/** Asks the person whether to leave the page they are on, then calls one of the two. */
export type LeaveGuard = (leave: () => void, stay: () => void) => void;
let guard: LeaveGuard | null = null;

/** Set while leaving the page would lose something. In-app links only; closing the tab is the browser's to ask about. */
export function setLeaveGuard(next: LeaveGuard | null): void {
  guard = next;
}

export function navigate(path: string, options: NavigateOptions = {}): void {
  if (path === location.pathname) return;
  if (guard) {
    guard(
      () => {
        guard = null;
        navigate(path, options);
      },
      () => options.stay?.(),
    );
    return;
  }
  const go = () => {
    history.pushState(null, "", path);
    window.dispatchEvent(new Event(ROUTE_EVENT));
    // A notebook fills the window and its panes scroll on their own; only the other pages start at the top.
    if (parseRoute(path.replace(/[?#].*$/u, "")).name !== "notebook") window.scrollTo?.(0, 0);
  };
  if (!options.transition) {
    go();
    options.after?.();
    return;
  }
  void viewTransition(go, options.transition).then(() => options.after?.());
}

export function useRoute(): Route {
  const [route, setRoute] = useState(() => parseRoute(location.pathname));
  useEffect(() => {
    const update = () => setRoute(parseRoute(location.pathname));
    window.addEventListener("popstate", update);
    window.addEventListener(ROUTE_EVENT, update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener(ROUTE_EVENT, update);
    };
  }, []);
  return route;
}

/** Click handler for in-app links: plain left clicks navigate in place, others behave as links. */
export function linkClick(path: string) {
  return (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(path);
  };
}
