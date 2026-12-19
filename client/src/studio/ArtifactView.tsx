import { useId, useState, type KeyboardEvent } from "react";
import type { Artifact, Citation } from "../../../shared/types";
import { chipLabel } from "../chat/render";
import { MatrixTable, type MatrixControls } from "./MatrixView";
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

/** One card at a time: Previous, Flip, Next; the arrow keys too while focus is inside. */
function StudyCards({ cards, artifact, onCite }: { cards: ReturnType<typeof read.flashcards>["cards"]; artifact: Artifact; onCite: OnCite }) {
  const [index, setIndex] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const card = cards[index];
  const go = (to: number) => {
    setIndex(Math.max(0, Math.min(cards.length - 1, to)));
    setFlipped(false);
  };
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowRight") go(index + 1);
    else if (event.key === "ArrowLeft") go(index - 1);
    else return;
    event.preventDefault();
  };
  if (!card) return null;
  return (
    <div className="study-cards" role="group" aria-label="Study the cards one at a time" onKeyDown={onKey}>
      <p className="study-count">
        Card {index + 1} of {cards.length}
      </p>
      <div key={`${index}-${flipped}`} className={`study-face${flipped ? " back" : ""}`} aria-live="polite">
        <span className="sr-only">{flipped ? "Answer: " : "Front: "}</span>
        {flipped ? (
          <p>
            {card.back} <Chips cites={card.citations} artifact={artifact} onCite={onCite} />
          </p>
        ) : (
          <p className="study-front">{card.front}</p>
        )}
      </div>
      <div className="study-actions">
        <button type="button" className="button secondary small" onClick={() => go(index - 1)} disabled={index === 0}>
          Previous
        </button>
        <button type="button" className="button primary small" aria-pressed={flipped} onClick={() => setFlipped((f) => !f)}>
          Flip
        </button>
        <button type="button" className="button secondary small" onClick={() => go(index + 1)} disabled={index === cards.length - 1}>
          Next
        </button>
      </div>
    </div>
  );
}

function Flashcards({ artifact, onCite }: { artifact: Artifact; onCite: OnCite }) {
  const { cards } = read.flashcards(artifact.body);
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());
  const [studying, setStudying] = useState(false);
  const base = useId();
  const allShown = cards.length > 0 && shown.size === cards.length;
  const toggle = (i: number) =>
    setShown((set) => {
      const next = new Set(set);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });
  return (
    <div className="artifact-body flashcards">
      <div className="card-tools">
        <button type="button" className="button secondary small" aria-pressed={studying} onClick={() => setStudying((s) => !s)}>
          Study one at a time
        </button>
        {!studying ? (
          <button type="button" className="text-button" onClick={() => setShown(allShown ? new Set() : new Set(cards.map((_, i) => i)))}>
            {allShown ? "Hide all" : "Show all"}
          </button>
        ) : null}
      </div>
      {studying ? (
        <StudyCards cards={cards} artifact={artifact} onCite={onCite} />
      ) : (
        <ul className="cards">
          {cards.map((card, i) => (
            <li key={i}>
              <button type="button" className="card-front" aria-expanded={shown.has(i)} aria-controls={`${base}-${i}`} onClick={() => toggle(i)}>
                {card.front}
              </button>
              <div id={`${base}-${i}`} className="card-back" hidden={!shown.has(i)}>
                {card.back} <Chips cites={card.citations} artifact={artifact} onCite={onCite} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Discussion({ artifact, onCite }: { artifact: Artifact; onCite: OnCite }) {
  const { groups } = read.discussion(artifact.body);
  let n = 0;
  return (
    <div className="artifact-body discussion">
      {groups.map((group, g) => {
        const start = n + 1;
        n += group.questions.length;
        return (
          <section key={g}>
            <h4>{group.heading}</h4>
            <ol start={start}>
              {group.questions.map((q, i) => (
                <li key={i}>
                  <p className="discussion-question">{q.question}</p>
                  <p className="discussion-draws">
                    <span className="discussion-label">Draws on:</span> {q.draws_on} <Chips cites={q.citations} artifact={artifact} onCite={onCite} />
                  </p>
                </li>
              ))}
            </ol>
          </section>
        );
      })}
    </div>
  );
}

export function ArtifactBody({ artifact, onCite, matrix }: { artifact: Artifact; onCite: OnCite; matrix?: MatrixControls }) {
  switch (artifact.kind) {
    case "matrix":
      return <MatrixTable artifact={artifact} onCite={onCite} {...(matrix ? { controls: matrix } : {})} />;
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
    case "flashcards":
      return <Flashcards artifact={artifact} onCite={onCite} />;
    case "discussion":
      return <Discussion artifact={artifact} onCite={onCite} />;
  }
}
