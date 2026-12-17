import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Citation, Message, Thread } from "../../../shared/types";
import { isAbort, messageOf } from "../api/client";
import { endpoints } from "../api/endpoints";
import { ConfirmDialog } from "../components/Modal";
import { modelParam, useApp } from "../lib/appContext";
import { useNotebook } from "../pages/notebookContext";
import { AnswerView } from "./AnswerView";
import { chipsToIds } from "./render";
import { runTurn } from "./turn";

const MAX_QUESTION = 8000;

interface Pending {
  question: string;
  content: string;
  citations: Citation[];
  status: string;
}

function SaveToNotes({ message, question }: { message: Message; question: string | undefined }) {
  const { notebookId, setNotes } = useNotebook();
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const save = async () => {
    setState("saving");
    try {
      const title = (question ?? "Answer").replace(/\s+/gu, " ").trim().slice(0, 120) || "Answer";
      const body = `${chipsToIds(message.content, message.citations)}${message.citations.length ? `\n\n${message.citations.map((c) => `- [${c.id}] S${c.source_n} ${c.source_title}${c.page ? `, page ${c.page}` : ""}`).join("\n")}` : ""}`;
      const { note } = await endpoints.createNote(notebookId, { title, body });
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

function Turn({ message, question, onCite }: { message: Message; question: string | undefined; onCite: (c: Citation) => void }) {
  if (message.role === "user") {
    return (
      <li className="message message-user">
        <h3 className="sr-only">You asked</h3>
        <p className="question">{message.content}</p>
      </li>
    );
  }
  return (
    <li className="message message-assistant">
      <h3 className="sr-only">Answer</h3>
      <AnswerView content={message.content} citations={message.citations} onCite={onCite} />
      <div className="answer-foot">
        {message.sources_used ? <p className="sources-read">{message.sources_used}</p> : null}
        <SaveToNotes message={message} question={question} />
      </div>
    </li>
  );
}

export function ConversationPane({ initialThreads }: { initialThreads: Thread[] }) {
  const { notebookId, sources, openViewer, touched } = useNotebook();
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
  const endRef = useRef<HTMLDivElement>(null);
  const ids = { thread: useId(), question: useId(), count: useId() };
  const ready = sources.filter((s) => s.included && s.status === "ready").length;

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

  useEffect(() => {
    endRef.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length, pending?.content]);

  const onCite = (citation: Citation) => openViewer({ sourceId: citation.source_id, seq: citation.seq });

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
    setPending({ question: content, content: "", citations: [], status: "Reading your sources" });
    setAnnounce("Reading your sources");
    setQuestion("");
    let finished = false;
    try {
      await runTurn(
        notebookId,
        tid,
        { content, ...modelParam(model) },
        {
          onStatus: (text) => {
            setPending((p) => (p ? { ...p, status: text } : p));
            setAnnounce(text);
          },
          onDelta: (text) => setPending((p) => (p ? { ...p, content: p.content + text } : p)),
          onCitations: (list) => setPending((p) => (p ? { ...p, citations: [...p.citations, ...list] } : p)),
        },
        abort.signal,
      );
      finished = true;
      setAnnounce("The answer is complete.");
    } catch (e) {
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
      // The stored messages are the record: they carry IDs and the "sources read" line.
      try {
        const { messages: stored } = await endpoints.messages(notebookId, tid);
        setMessages(stored);
        if (!finished && stored.at(-1)?.role === "assistant") setQuestion("");
      } catch {
        // Keep what is on screen.
      }
      setPending(null);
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

  const questionOf = (index: number) => {
    for (let i = index - 1; i >= 0; i--) if (messages[i]?.role === "user") return messages[i]?.content;
    return undefined;
  };

  return (
    <div className="pane-inner conversation">
      <div className="pane-head">
        <h2 id="conversation-heading">Conversation</h2>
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

      <div className="messages-wrap">
        {loading ? <p className="loading">Loading the conversation…</p> : null}
        {!loading && !messages.length && !pending ? (
          <div className="empty-state">
            <h3>Ask about your sources</h3>
            <p>Answers cite numbered passages. Select a number to see the passage in its source.</p>
          </div>
        ) : null}
        <ol className="messages" aria-labelledby="conversation-heading">
          {messages.map((m, i) => (
            <Turn key={m.id} message={m} question={questionOf(i)} onCite={onCite} />
          ))}
          {pending ? (
            <>
              <li className="message message-user">
                <h3 className="sr-only">You asked</h3>
                <p className="question">{pending.question}</p>
              </li>
              <li className="message message-assistant message-pending" aria-busy="true">
                <h3 className="sr-only">Answer, in progress</h3>
                {pending.content ? <AnswerView content={pending.content} citations={pending.citations} onCite={onCite} markUncited={false} /> : null}
                <p className="status-line">
                  <span className="spinner" aria-hidden="true" /> {pending.status}
                </p>
              </li>
            </>
          ) : null}
        </ol>
        <div ref={endRef} />
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {announce}
      </p>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}

      <form className="ask-form" onSubmit={(e) => void ask(e)}>
        <label htmlFor={ids.question} className="sr-only">
          Your question
        </label>
        <textarea
          id={ids.question}
          rows={3}
          value={question}
          maxLength={MAX_QUESTION}
          placeholder={ready ? "Ask a question about your sources…" : "Add a source and wait for it to be ready to ask questions."}
          onChange={(e) => setQuestion(e.target.value)}
          onKeyDown={onKeyDown}
          aria-describedby={ids.count}
        />
        <div className="ask-row">
          <p id={ids.count} className="help">
            {question.length > MAX_QUESTION - 1000 ? `${question.length.toLocaleString("en-US")} of 8,000 characters. ` : ""}
            Enter to send, Shift+Enter for a new line. {ready ? `Uses ${ready} ticked ${ready === 1 ? "source" : "sources"}.` : ""}
          </p>
          {pending ? (
            <button type="button" className="button secondary" onClick={() => controller.current?.abort()}>
              Stop
            </button>
          ) : (
            <button type="submit" className="button primary" disabled={!question.trim() || !ready}>
              Ask
            </button>
          )}
        </div>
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
