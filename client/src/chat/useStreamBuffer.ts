// Evens out a streamed answer. Deltas arrive in uneven lumps at network pace; they are queued as
// words and revealed once per animation frame, max(1, ceil(queue / 10)) words a frame, so there is
// at most one render a frame and the reveal speeds up when it falls behind. Under reduced motion,
// and when the answer is done, everything queued is shown at once.
import { useCallback, useEffect, useRef, useState } from "react";
import { reducedMotion } from "../lib/motion";

const WORDS = /\S+\s*|\s+/gu;

export function useStreamBuffer() {
  const [text, setText] = useState("");
  const queue = useRef<string[]>([]);
  const frame = useRef<number | null>(null);

  const cancel = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };

  const drain = useCallback(() => {
    frame.current = null;
    const take = Math.max(1, Math.ceil(queue.current.length / 10));
    const words = queue.current.splice(0, take).join("");
    if (words) setText((t) => t + words);
    if (queue.current.length) frame.current = requestAnimationFrame(drain);
  }, []);

  const flush = useCallback(() => {
    cancel();
    const rest = queue.current.join("");
    queue.current = [];
    if (rest) setText((t) => t + rest);
  }, []);

  const push = useCallback(
    (delta: string) => {
      if (!delta) return;
      if (reducedMotion() || typeof requestAnimationFrame !== "function") {
        setText((t) => t + delta);
        return;
      }
      queue.current.push(...(delta.match(WORDS) ?? []));
      if (frame.current === null) frame.current = requestAnimationFrame(drain);
    },
    [drain],
  );

  const reset = useCallback(() => {
    cancel();
    queue.current = [];
    setText("");
  }, []);

  useEffect(() => cancel, []);

  return { text, push, flush, reset };
}
