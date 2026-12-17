// Two client-side routes under /notebook/: the list ("/notebook/") and a notebook
// ("/notebook/n/<id>"). History API only; the Worker serves index.html for both.
import { useEffect, useState } from "react";
import { BASE } from "../api/client";

export type Route = { name: "list" } | { name: "notebook"; id: string };

export function parseRoute(pathname: string): Route {
  const match = new RegExp(`^${BASE}/n/([^/]+)/?$`, "u").exec(pathname);
  if (match?.[1]) return { name: "notebook", id: decodeURIComponent(match[1]) };
  return { name: "list" };
}

export const notebookPath = (id: string) => `${BASE}/n/${encodeURIComponent(id)}`;
export const listPath = () => `${BASE}/`;

const ROUTE_EVENT = "cail-notebook:navigate";

export function navigate(path: string): void {
  if (path === location.pathname) return;
  history.pushState(null, "", path);
  window.dispatchEvent(new Event(ROUTE_EVENT));
  window.scrollTo?.(0, 0);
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
