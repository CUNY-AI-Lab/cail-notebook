import { useId, useState } from "react";
import type { Artifact, Citation } from "../../../shared/types";
import { chipLabel } from "../chat/render";
import { orderedEvents, read, type Cites } from "./types";

type OnCite = (citation: Citation, chip?: HTMLElement) => void;

/** Chip buttons for a studio item's citations (chip numbers into artifact.citations). */
export function Chips({ cites, artifact, onCite }: { cites: Cites; artifact: Artifact; onCite: OnCite }) {
  if (!cites.length) return null;
  return (
    <span className="chips">
      {cites.map((n) => {
        const citation = artifact.citations.find((c) => c.marker === n);
        const label = chipLabel(n, citation);
        return (
          <button key={n} type="button" className="chip" aria-label={label} title={label} disabled={!citation} onClick={(e) => citation && onCite(citation, e.currentTarget)}>
            {n}
          </button>
        );
      })}
    </span>
  );
}

function Summary({ artifact, onCite }: { artifact: Artifact; onCite: OnCite }) {
  const body = read.summary(artifact.body);
  return (
    <div className="artifact-body">
      {body.title && body.title !== artifact.title ? <h4>{body.title}</h4> : null}
      <p>{body.overview}</p>
      {body.sections.map((section, i) => (
        <section key={i}>
          <h4>{section.heading}</h4>
          <ul>
            {section.points.map((point, j) => (
              <li key={j}>
                {point.text} <Chips cites={point.citations} artifact={artifact} onCite={onCite} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function StudyGuide({ artifact, onCite }: { artifact: Artifact; onCite: OnCite }) {
  const body = read.study_guide(artifact.body);
  return (
    <div className="artifact-body">
      {body.key_terms.length ? (
        <section>
          <h4>Key terms</h4>
          <dl className="terms">
            {body.key_terms.map((t, i) => (
              <div key={i}>
                <dt>{t.term}</dt>
                <dd>
                  {t.definition} <Chips cites={t.citations} artifact={artifact} onCite={onCite} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {body.concepts.length ? (
        <section>
          <h4>Concepts</h4>
          {body.concepts.map((c, i) => (
            <div key={i} className="concept">
              <h5>{c.heading}</h5>
              <p>
                {c.explanation} <Chips cites={c.citations} artifact={artifact} onCite={onCite} />
              </p>
            </div>
          ))}
        </section>
      ) : null}
      {body.review_questions.length ? (
        <section>
          <h4>Review questions</h4>
          <ol>
            {body.review_questions.map((q, i) => (
              <li key={i}>
                <details>
                  <summary>{q.question}</summary>
                  <p>
                    {q.answer} <Chips cites={q.citations} artifact={artifact} onCite={onCite} />
                  </p>
                </details>
              </li>
            ))}
          </ol>
        </section>
      ) : null}
    </div>
  );
}

function Faq({ artifact, onCite }: { artifact: Artifact; onCite: OnCite }) {
  const body = read.faq(artifact.body);
  return (
    <div className="artifact-body">
      {body.items.map((item, i) => (
        <details key={i} className="faq-item">
          <summary>{item.question}</summary>
          <p>
            {item.answer} <Chips cites={item.citations} artifact={artifact} onCite={onCite} />
          </p>
        </details>
      ))}
    </div>
  );
}

function Timeline({ artifact, onCite }: { artifact: Artifact; onCite: OnCite }) {
  const events = orderedEvents(read.timeline(artifact.body));
  return (
    <ol className="artifact-body timeline">
      {events.map((e, i) => (
        <li key={i}>
          <span className="timeline-date">{e.date_text}</span>
          <span className="timeline-event">
            {e.event} <Chips cites={e.citations} artifact={artifact} onCite={onCite} />
          </span>
        </li>
      ))}
    </ol>
  );
}

const LETTERS = ["A", "B", "C", "D"];

function QuizQuestion({ question, index, artifact, onCite }: { question: ReturnType<typeof read.quiz>["questions"][number]; index: number; artifact: Artifact; onCite: OnCite }) {
  const [choice, setChoice] = useState<number | null>(null);
  const [revealed, setRevealed] = useState(false);
  const name = useId();
  const correct = choice === question.correct_index;
  return (
    <li className="quiz-question">
      <fieldset>
        <legend>
          <span className="quiz-number">{index + 1}.</span> {question.question}
        </legend>
        {question.choices.map((text, c) => (
          <label key={c} className={`quiz-choice${revealed && c === question.correct_index ? " quiz-correct" : ""}${revealed && c === choice && !correct ? " quiz-wrong" : ""}`}>
            <input type="radio" name={name} checked={choice === c} onChange={() => { setChoice(c); setRevealed(false); }} />
            <span>
              <span className="quiz-letter">{LETTERS[c]}.</span> {text}
            </span>
          </label>
        ))}
      </fieldset>
      <div className="quiz-actions">
        <button type="button" className="button secondary small" onClick={() => setRevealed(true)} disabled={choice === null}>
          Check answer
        </button>
        <button type="button" className="text-button" onClick={() => setRevealed(true)}>
          Show answer
        </button>
      </div>
      {revealed ? (
        <div className="quiz-feedback" role="status">
          <p>
            <strong>{choice === null ? `The answer is ${LETTERS[question.correct_index] ?? "?"}.` : correct ? "Correct." : `Not quite: the answer is ${LETTERS[question.correct_index] ?? "?"}.`}</strong>{" "}
            {question.explanation} <Chips cites={question.citations} artifact={artifact} onCite={onCite} />
          </p>
        </div>
      ) : null}
    </li>
  );
}

function Quiz({ artifact, onCite }: { artifact: Artifact; onCite: OnCite }) {
  const body = read.quiz(artifact.body);
  return (
    <ol className="artifact-body quiz">
      {body.questions.map((q, i) => (
        <QuizQuestion key={i} question={q} index={i} artifact={artifact} onCite={onCite} />
      ))}
    </ol>
  );
}

export function ArtifactBody({ artifact, onCite }: { artifact: Artifact; onCite: OnCite }) {
  switch (artifact.kind) {
    case "summary":
      return <Summary artifact={artifact} onCite={onCite} />;
    case "study_guide":
      return <StudyGuide artifact={artifact} onCite={onCite} />;
    case "faq":
      return <Faq artifact={artifact} onCite={onCite} />;
    case "timeline":
      return <Timeline artifact={artifact} onCite={onCite} />;
    case "quiz":
      return <Quiz artifact={artifact} onCite={onCite} />;
  }
}
