import { sourceRef } from "../lib/citeLabel";
import { useEffect, useId, useLayoutEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Citation, Message, Thread } from "../../../shared/types";
import { isAbort, messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { Icon } from "../components/Icon";
import { ConfirmDialog } from "../components/Modal";
import { modelParam, useApp } from "../lib/appContext";
import { useStickToBottom } from "../lib/useStickToBottom";
import { useNotebook } from "../pages/notebookContext";
import { AnswerView } from "./AnswerView";
import { CitationPreview, useCitationPreview } from "./CitationPreview";
import { chipsToIds } from "./render";
import { runTurn } from "./turn";
import { useStreamBuffer } from "./useStreamBuffer";
import { useCommands } from "../lib/commands";
import { ReadAloud } from "../components/ReadAloud";
import { downloadText, fileSlug } from "../lib/download";
import { speechText } from "../studio/markdown";
import { CHIP, NO_SOURCE } from "../../../shared/citations";
import type { SourceSummary } from "../../../shared/types";

/** What Read aloud says for an answer: its words, without chips, marks or the list of passages. */
function answerSpeech(message: Message): string {
  return speechText(message.content.replace(new RegExp(CHIP.source, "gu"), "").split(NO_SOURCE).join(""));
}

/** An answer is read in the language of its first cited source, else the page's. */
function answerLang(message: Message, sources: SourceSummary[]): string | null {
  const first = message.citations[0];
  return (first && sources.find((s) => s.id === first.source_id)?.language) || null;
}

const MAX_QUESTION = 8000;
const STARTERS = ["What are the main arguments?", "Where do these sources disagree?", "What should I read first, and why?"];

interface Pending {
  /** Client key of the turn: the stored messages that replace it keep it, so their DOM nodes stay. */
  key: string;
  question: string;
  citations: Citation[];
  status: string;
}

let turnCount = 0;

type AnswerPreview = (target: { citation: Citation; chip: HTMLElement } | null, via: "pointer" | "focus", pointerType?: string) => void;

/** Answer text for notes and the clipboard: chips become passage IDs, with a list of the passages. */
function answerText(message: Message): string {
  return `${chipsToIds(message.content, message.citations)}${message.citations.length ? `\n\n${message.citations.map((c) => `- [${c.id}] ${sourceRef(c)}${c.page ? `, page ${c.page}` : ""}`).join("\n")}` : ""}`;
}

function SaveToNotes({ message, question }: { message: Message; question: string | undefined }) {
  const { notebookId, setNotes } = useNotebook();
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const save = async () => {
    setState("saving");
    try {
      const title = (question ?? "Answer").replace(/\s+/gu, " ").trim().slice(0, 120) || "Answer";
      const { note } = await endpoints.createNote(notebookId, { title, body: answerText(message) });
      setNotes((notes) => [note, ...notes]);
      setState("saved");
    } catch {
      setState("error");
    }
  };
  return (
    <button type="button" className="text-button" onClick={() => void save()} disabled={state === "saving" || state === "saved"}>
      {state === "saved" ? "Saved to notes" : state === "saving" ? "Saving…" : state === "error" ? "Could not save; try again" : "Save to notes"}
    </button>
  );
}

function CopyAnswer({ message }: { message: Message }) {
  const [state, setState] = useState<"idle" | "copied" | "error">("idle");
  if (typeof navigator === "undefined" || !navigator.clipboard) return null;
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(answerText(message));
      setState("copied");
    } catch {
      setState("error");
    }
  };
  return (
    <button type="button" className="text-button" onClick={() => void copy()}>
      {state === "copied" ? "Copied" : state === "error" ? "Could not copy" : "Copy"}
    </button>
  );
}

/** The answer as a Markdown file: the question as a heading, the answer with passage IDs, the passages. */
function DownloadAnswer({ message, question }: { message: Message; question: string | undefined }) {
  const title = (question ?? "Answer").replace(/\s+/gu, " ").trim() || "Answer";
  return (
    <button type="button" className="text-button" onClick={() => downloadText(`${fileSlug(title)}.md`, "text/markdown", `# ${title}\n\n${answerText(message).trim()}\n`)}>
      Download
    </button>
  );
}

function Question({ text }: { text: string }) {
  return (
    <li className="message message-user">
      <h3 className="sr-only">You asked</h3>
      <p className="question">{text}</p>
    </li>
  );
}

/**
 * One answer, streaming or stored. The same component (under the same key) shows both, so when the
 * stored message replaces the streamed one nothing on screen is re-created.
 */
function Answer({
  content,
  citations,
  onCite,
  onPreview,
  streaming,
  status,
  message,
  question,
}: {
  content: string;
  citations: Citation[];
  onCite: (c: Citation, chip: HTMLButtonElement) => void;
  onPreview: AnswerPreview;
  streaming: boolean;
  status?: string;
  message?: Message;
  question?: string;
}) {
  const { sources } = useNotebook();
  return (
    <li className="message message-assistant" aria-busy={streaming || undefined}>
      <h3 className="sr-only">{streaming ? "Answer, in progress" : "Answer"}</h3>
      {content ? <AnswerView content={content} citations={citations} onCite={onCite} onPreview={onPreview} markUncited={!streaming} streaming={streaming} /> : null}
      {streaming && !content ? (
        <p className="status-line">
          <span className="dots" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
          <span key={status} className="status-text">
            {status}
          </span>
        </p>
      ) : null}
      {!streaming && message ? (
        <div className="answer-foot">
          {message.sources_used ? <p className="sources-read">{message.sources_used}</p> : null}
          <div className="answer-actions">
            <CopyAnswer message={message} />
            <DownloadAnswer message={message} question={question} />
            <SaveToNotes message={message} question={question} />
            <ReadAloud text={() => answerSpeech(message)} lang={answerLang(message, sources)} what="this answer" />
          </div>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Up to three questions to start with: one each from different ticked sources, the most recently
 * added first, made up with the general ones when there are fewer.
 */
export function starterQuestions(sources: SourceSummary[], ticks: ReadonlySet<string>): string[] {
  const fromSources = sources
    .filter((s) => ticks.has(s.id) && s.status === "ready" && s.questions.length)
    .sort((a, b) => b.created_at - a.created_at || b.n - a.n)
    .map((s) => s.questions[0]!)
    .slice(0, 3);
  return [...fromSources, ...STARTERS].filter((q, i, all) => all.indexOf(q) === i).slice(0, 3);
}

/** The owner's description: a paragraph above an empty conversation, one line with More otherwise. */
function Description({ text, full }: { text: string; full: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (full) {
    return (
      <section className="notebook-description" aria-labelledby={id}>
        <h3 id={id}>Start here</h3>
        <p>{text}</p>
      </section>
    );
  }
  return (
    <section className={`notebook-description compact${open ? " open" : ""}`} aria-labelledby={id}>
      <h3 id={id} className="sr-only">
        Start here
      </h3>
      <p id={`${id}-text`}>{text}</p>
      <button type="button" className="text-button" aria-expanded={open} aria-controls={`${id}-text`} onClick={() => setOpen((o) => !o)}>
        {open ? "Less" : "More"}
        <span className="sr-only"> of the description</span>
      </button>
    </section>
  );
}

function EmptyState({ onStarter }: { onStarter: (text: string) => void }) {
  const { sources, addSource, ticks, canAdd } = useNotebook();
  const ready = sources.some((s) => ticks.has(s.id) && s.status === "ready");
  if (!sources.length && !canAdd) {
    return (
      <div className="empty-state">
        <h3>No sources yet</h3>
        <p>The owner adds the sources for this notebook. Once they have, you can ask questions of them here.</p>
      </div>
    );
  }
  if (!sources.length) {
    return (
      <div className="empty-state">
        <h3>Start with something to read</h3>
        <p>Add readings, transcripts or notes, then ask questions of them. Answers cite the passages they come from.</p>
        <div className="ways">
          <button type="button" className="way" onClick={() => addSource("file")}>
            <Icon name="upload" />
            Upload files
          </button>
          <button type="button" className="way" onClick={() => addSource("paste")}>
            <Icon name="paste" />
            Paste text
          </button>
          <button type="button" className="way" onClick={() => addSource("url")}>
            <Icon name="link" />
            Web address
          </button>
        </div>
      </div>
    );
  }
  if (!ready) {
    return (
      <div className="empty-state">
        <h3>Getting your sources ready</h3>
        <p>You can ask as soon as one of the ticked sources is ready.</p>
      </div>
    );
  }
  return (
    <div className="empty-state">
      <h3>Ask about your sources</h3>
      <p>Answers cite numbered passages. Select a number to read the passage in its source.</p>
      <div className="starters" role="group" aria-label="Questions to start with">
        {starterQuestions(sources, ticks).map((text) => (
          <button key={text} type="button" className="starter" onClick={() => onStarter(text)}>
            {text}
          </button>
        ))}
      </div>
    </div>
  );
}

export function ConversationPane({ initialThreads }: { initialThreads: Thread[] }) {
  const { notebookId, sources, openViewer, touched, showPane, sourceScope, ticks, settings, openAnswering, setComposer } = useNotebook();
  const { model, refreshQuota } = useApp();
  const [threads, setThreads] = useState<Thread[]>(initialThreads);
  const [threadId, setThreadId] = useState<string | null>(initialThreads[0]?.id ?? null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(false);
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const keys = useRef(new Map<string, string>());
  const box = useRef<HTMLTextAreaElement>(null);
  const buffer = useStreamBuffer();
  const stick = useStickToBottom();
  const ids = { thread: useId(), question: useId(), count: useId() };
  const ready = sources.filter((s) => ticks.has(s.id) && s.status === "ready").length;

  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (!threadId) {
      setMessages([]);
      return;
    }
    let live = true;
    setLoading(true);
    endpoints.messages(notebookId, threadId).then(
      (r) => live && setMessages(r.messages),
      (e) => live && setError(messageOf(e)),
    ).finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [notebookId, threadId]);

  // Keep the end in view while the reader is there; never pull them back once they scroll up.
  const follow = stick.follow;
  useLayoutEffect(() => follow(), [follow, messages, buffer.text, pending?.status]);

  // The question box grows with its text, up to a limit (set through the CSSOM, which the CSP allows).
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [question]);

  const preview = useCitationPreview();
  const onCite = (citation: Citation, chip: HTMLButtonElement) => {
    preview.hideNow();
    openViewer({ sourceId: citation.source_id, seq: citation.seq, opener: chip });
  };

  const newThread = async () => {
    setError(null);
    try {
      const { thread } = await endpoints.createThread(notebookId);
      setThreads((list) => [thread, ...list]);
      setThreadId(thread.id);
      return thread.id;
    } catch (e) {
      setError(messageOf(e));
      return null;
    }
  };

  const deleteThread = async () => {
    if (!threadId) return;
    try {
      await endpoints.deleteThread(notebookId, threadId);
      const rest = threads.filter((t) => t.id !== threadId);
      setThreads(rest);
      setThreadId(rest[0]?.id ?? null);
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setConfirmDelete(false);
    }
  };

  const ask = async (event?: FormEvent) => {
    event?.preventDefault();
    const content = question.trim();
    if (!content || pending) return;
    if (content.length > MAX_QUESTION) {
      setError("That question is too long. Keep it under 8,000 characters.");
      return;
    }
    setError(null);
    const tid = threadId ?? (await newThread());
    if (!tid) return;
    const abort = (controller.current = new AbortController());
    const key = `turn-${++turnCount}`;
    buffer.reset();
    stick.jump();
    setPending({ key, question: content, citations: [], status: "Reading your sources" });
    setAnnounce("Reading your sources");
    setQuestion("");
    let finished = false;
    try {
      const done = await runTurn(
        notebookId,
        tid,
        { content, ...modelParam(model), sourceIds: sourceScope },
        {
          onStatus: (text) => {
            setPending((p) => (p ? { ...p, status: text } : p));
            setAnnounce(text);
          },
          onDelta: buffer.push,
          onCitations: (list) => setPending((p) => (p ? { ...p, citations: [...p.citations, ...list] } : p)),
        },
        abort.signal,
      );
      finished = true;
      buffer.flush();
      keys.current.set(done.user_message_id, `${key}-q`);
      keys.current.set(done.message_id, `${key}-a`);
      setAnnounce("The answer is complete.");
    } catch (e) {
      buffer.flush();
      if (isAbort(e) || abort.signal.aborted) setAnnounce("Stopped.");
      else {
        setError(messageOf(e));
        setAnnounce("");
      }
      if (!finished) setQuestion((q) => q || content);
    } finally {
      controller.current = null;
      touched();
      refreshQuota();
      // The stored messages are the record: they carry IDs and the "sources read" line. They take
      // the streamed turn's keys, so the answer on screen stays the same elements.
      try {
        const { messages: stored } = await endpoints.messages(notebookId, tid);
        setMessages(stored);
        if (!finished && stored.at(-1)?.role === "assistant") setQuestion("");
      } catch {
        // Keep what is on screen.
      }
      setPending(null);
      buffer.reset();
      if (threads.find((t) => t.id === tid)?.title === "New conversation") {
        endpoints.listThreads(notebookId).then((r) => setThreads(r.threads), () => undefined);
      }
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void ask();
    }
  };

  useCommands("conversation", () => [
    {
      id: "ask",
      label: "Ask a question",
      group: "Action",
      icon: "chat",
      run: () => {
        showPane("conversation");
        requestAnimationFrame(() => box.current?.focus());
      },
    },
    { id: "new-conversation", label: "Start a new conversation", group: "Action", icon: "plus", run: () => void newThread().then(() => box.current?.focus()) },
  ]);

  const startWith = (text: string) => {
    setQuestion(text);
    box.current?.focus();
  };

  // "Ask about selection" in the reader fills the box (keeping anything typed after the quote).
  useEffect(() => {
    setComposer((text) => {
      setQuestion((q) => (q.trim() ? `${text}${q}` : text));
      const el = box.current;
      if (el) {
        el.focus();
        requestAnimationFrame(() => el.setSelectionRange(el.value.length, el.value.length));
      }
    });
    return () => setComposer(null);
  }, [setComposer]);

  const questionOf = (index: number) => {
    for (let i = index - 1; i >= 0; i--) if (messages[i]?.role === "user") return messages[i]?.content;
    return undefined;
  };
  const keyOf = (m: Message) => keys.current.get(m.id) ?? m.id;

  return (
    <div className="conversation">
      <div className="pane-head">
        <h2 id="conversation-heading">Conversation</h2>
        {settings.answer_mode === "tutor" || settings.instructions ? (
          <button type="button" className="text-button answering-button" onClick={openAnswering}>
            {settings.answer_mode === "tutor" ? "Tutor mode" : "Owner's instructions"}
          </button>
        ) : null}
        <div className="thread-controls">
          {threads.length ? (
            <>
              <label htmlFor={ids.thread} className="sr-only">
                Conversation
              </label>
              <select id={ids.thread} value={threadId ?? ""} onChange={(e) => setThreadId(e.target.value || null)} disabled={Boolean(pending)}>
                {threads.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          <button type="button" className="button secondary small" onClick={() => void newThread()} disabled={Boolean(pending)}>
            New
          </button>
          {threadId ? (
            <button type="button" className="text-button danger" onClick={() => setConfirmDelete(true)} disabled={Boolean(pending)}>
              Delete{" "}<span className="sr-only">this conversation</span>
            </button>
          ) : null}
        </div>
      </div>

      <div className="thread" ref={stick.ref}>
        {settings.description ? <Description text={settings.description} full={!loading && !messages.length && !pending} /> : null}
        {loading ? <p className="loading">Loading the conversation…</p> : null}
        {!loading && !messages.length && !pending ? <EmptyState onStarter={startWith} /> : null}
        <ol className="messages" aria-labelledby="conversation-heading">
          {/* One flat list, so a streamed turn's keys carry over to the stored messages. */}
          {[
            ...messages.map((m, i) =>
              m.role === "user" ? (
                <Question key={keyOf(m)} text={m.content} />
              ) : (
                <Answer key={keyOf(m)} content={m.content} citations={m.citations} onCite={onCite} onPreview={preview.onChip} streaming={false} message={m} question={questionOf(i)} />
              ),
            ),
            ...(pending
              ? [
                  <Question key={`${pending.key}-q`} text={pending.question} />,
                  <Answer key={`${pending.key}-a`} content={buffer.text} citations={pending.citations} onCite={onCite} onPreview={preview.onChip} streaming status={pending.status} />,
                ]
              : []),
          ]}
        </ol>
      </div>
      {!stick.pinned && (pending || messages.length) ? (
        <button type="button" className="latest" onClick={stick.jump}>
          <Icon name="down" />
          Latest
        </button>
      ) : null}

      {preview.target ? <CitationPreview target={preview.target} onEnter={preview.keep} onLeave={preview.hideSoon} onDismiss={preview.hideNow} /> : null}
      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>
      {error ? (
        <p className="error-text conversation-error" role="alert">
          {error}
        </p>
      ) : null}

      <form className="composer" onSubmit={(e) => void ask(e)}>
        <label htmlFor={ids.question} className="sr-only">
          Your question
        </label>
        <div className="composer-field">
          <textarea
            ref={box}
            id={ids.question}
            rows={1}
            value={question}
            maxLength={MAX_QUESTION}
            placeholder={ready ? "Ask a question about your sources…" : "Add a source and wait for it to be ready to ask questions."}
            onChange={(e) => setQuestion(e.target.value)}
            onKeyDown={onKeyDown}
            aria-describedby={ids.count}
          />
          {pending ? (
            <button type="button" className="send stop" aria-label="Stop" onClick={() => controller.current?.abort()}>
              <Icon name="stop" />
            </button>
          ) : (
            <button type="submit" className="send" aria-label="Ask" disabled={!question.trim() || !ready}>
              <Icon name="send" />
            </button>
          )}
        </div>
        <p id={ids.count} className="composer-hint">
          {question.length > MAX_QUESTION - 1000 ? `${question.length.toLocaleString("en-US")} of 8,000 characters. ` : ""}
          Enter to send, Shift+Enter for a new line. {ready ? `Uses ${ready} ticked ${ready === 1 ? "source" : "sources"}.` : ""}
        </p>
      </form>

      {confirmDelete ? (
        <ConfirmDialog
          title="Delete this conversation?"
          message={<p>Its questions and answers will be deleted. Notes you saved from it stay.</p>}
          confirmLabel="Delete conversation"
          onConfirm={deleteThread}
          onClose={() => setConfirmDelete(false)}
        />
      ) : null}
    </div>
  );
}
