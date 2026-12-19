// "Read aloud" for an answer, a study aid or a note: Read aloud → Pause → Resume, with Stop while it
// reads. Shown only where the browser can speak. No live region: it would talk over the voice.
import { useEffect, useId, useSyncExternalStore } from "react";
import { reader, speechSupported } from "../lib/speech";

const TITLE = "Uses your device's own voice; quality varies by browser.";

export function ReadAloud({ text, lang, what }: { text: () => string; lang?: string | null; what: string }) {
  const id = useId();
  const state = useSyncExternalStore(reader.subscribe, () => (reader.owner === id ? reader.state : "idle"), () => "idle" as const);
  // Leaving the answer, study aid or notebook stops its reading.
  useEffect(() => () => reader.stop(id), [id]);
  if (!speechSupported()) return null;
  const press = () => {
    if (state === "speaking") reader.pause();
    else if (state === "paused") reader.resume();
    else reader.speak(id, text(), lang ?? (document.documentElement.lang || null));
  };
  return (
    <>
      <button type="button" className="text-button" title={TITLE} onClick={press} aria-label={`${state === "speaking" ? "Pause" : state === "paused" ? "Resume" : "Read aloud"}: ${what}`}>
        {state === "speaking" ? "Pause" : state === "paused" ? "Resume" : "Read aloud"}
      </button>
      {state !== "idle" ? (
        <button type="button" className="text-button" onClick={() => reader.stop(id)} aria-label={`Stop reading: ${what}`}>
          Stop
        </button>
      ) : null}
    </>
  );
}
