// Printing one item (a study aid or a note) and nothing else: the item is rendered into a sheet at
// the end of <body>, `printing` is set on <body> (print CSS then hides everything else), and both
// go after printing.
import { useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

let show: ((node: ReactNode) => void) | null = null;

/** Prints `node` alone. */
export function printItem(node: ReactNode): void {
  show?.(node);
}

/** Mount once on the page that offers Print. */
export function PrintHost() {
  const [node, setNode] = useState<ReactNode>(null);
  useEffect(() => {
    show = setNode;
    return () => {
      if (show === setNode) show = null;
    };
  }, []);
  useEffect(() => {
    if (!node) return;
    const body = document.body;
    body.classList.add("printing");
    const done = () => {
      body.classList.remove("printing");
      setNode(null);
    };
    window.addEventListener("afterprint", done, { once: true });
    window.print();
    return () => {
      window.removeEventListener("afterprint", done);
      body.classList.remove("printing");
    };
  }, [node]);
  return node ? createPortal(<div className="print-sheet">{node}</div>, document.body) : null;
}
