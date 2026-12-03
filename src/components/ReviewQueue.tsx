import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { PipelineRun, StageNumber } from '../shared/types';
import { isSafeExternalUrl } from '../lib/api';

interface ReviewQueueProps {
  run: PipelineRun | null;
  runs: PipelineRun[];
  onSelectRun: (run: PipelineRun) => void;
}

type ReviewTab = StageNumber | 'rejections';

export function ReviewQueue({ run, runs, onSelectRun }: ReviewQueueProps) {
  const [tab, setTab] = useState<ReviewTab>(6);

  if (!run) {
    return (
      <div className="rounded-xl border border-border bg-bg-secondary p-10 text-center space-y-2">
        <h2 className="text-base font-semibold text-text-primary">Review Queue Empty</h2>
        <p className="text-xs text-text-muted">
          Run a batch in Pipeline Controls or select a past run from Run History to inspect stage outputs.
        </p>
      </div>
    );
  }

  const tabs: Array<{ id: ReviewTab; label: string; count: number }> = [
    { id: 1, label: 'Stage 1 · Discoveries', count: run.stage_outputs.discoveries.length },
    { id: 2, label: 'Stage 2 · Accepted', count: run.stage_outputs.accepted_discoveries.length },
    { id: 3, label: 'Stage 3 · Drafts', count: run.stage_outputs.draft_questions.length },
    { id: 4, label: 'Stage 4 · Edited', count: run.stage_outputs.edited_questions.length },
    { id: 5, label: 'Stage 5 · Styled', count: run.stage_outputs.styled_questions.length },
    { id: 6, label: 'Stage 6 · Approved', count: run.stage_outputs.approved_questions.length },
    { id: 'rejections', label: 'Audit Rejections', count: run.internal_rejections.length },
  ];

  return (
    <div className="space-y-5">
      {/* Header & Run Switcher */}
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h2 className="text-base font-semibold text-text-primary">
            Candidate Review · <span className="font-mono">{run.run_id}</span>
          </h2>
          <p className="text-xs text-text-muted mt-0.5 tabular-nums">
            {run.config.target_category} · {run.status} · Storage: {run.storage_backend} ·
            Approved: {run.internal_summary.approved_count}
          </p>
        </div>

        {runs.length > 0 && (
          <select
            value={run.run_id}
            onChange={(e) => {
              const found = runs.find((r) => r.run_id === e.target.value);
              if (found) onSelectRun(found);
            }}
            aria-label="Inspect run in review queue"
            className="h-9 px-3 rounded-lg border border-border bg-bg-secondary text-xs font-mono text-text-primary"
          >
            {runs.map((r) => (
              <option key={r.run_id} value={r.run_id}>
                {r.run_id} ({r.status} · {r.internal_summary.approved_count} approved)
              </option>
            ))}
          </select>
        )}
      </div>

      {/* Stage Selector Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {tabs.map((t) => (
          <button
            key={String(t.id)}
            type="button"
            onClick={() => setTab(t.id)}
            className={`px-3 py-2 rounded-lg border text-xs font-medium whitespace-nowrap tabular-nums ${
              tab === t.id
                ? 'border-accent-primary bg-bg-tertiary text-text-primary'
                : 'border-border-light bg-bg-secondary text-text-muted hover:text-text-primary'
            }`}
          >
            {t.label} ({t.count})
          </button>
        ))}
      </div>

      {/* Stage 1: Discoveries */}
      {tab === 1 && (
        <div className="space-y-3">
          {run.stage_outputs.discoveries.length === 0 ? (
            <div className="rounded-xl border border-border bg-bg-secondary p-8 text-center text-xs text-text-muted">
              No Stage 1 discoveries recorded for this run yet.
            </div>
          ) : (
            run.stage_outputs.discoveries.map((d) => (
              <article
                key={d.discovery_id}
                className="rounded-xl border border-border bg-bg-secondary p-5 space-y-2.5"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-text-muted">
                  <span className="font-mono">
                    {d.discovery_id} · {d.category} · {d.subcategory}
                  </span>
                  <span className="font-mono text-info">{d.ledger_match}</span>
                </div>
                <h3 className="text-sm font-semibold text-text-primary">{d.title}</h3>
                <p className="text-sm text-text-secondary">{d.discovery_statement}</p>
                <div className="text-xs text-text-muted">
                  Angle: <span className="text-text-secondary">{d.potential_trivia_angle}</span>
                </div>
                <div className="pt-2 border-t border-border-light flex flex-wrap gap-3 text-xs">
                  {d.source_leads.map((s, idx) =>
                    isSafeExternalUrl(s.url) ? (
                      <a
                        key={`${s.url}-${idx}`}
                        href={s.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-info hover:underline inline-flex items-center gap-1"
                      >
                        {s.publisher || s.title}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : null,
                  )}
                </div>
              </article>
            ))
          )}
        </div>
      )}

      {/* Stage 2: Accepted Discoveries */}
      {tab === 2 && (
        <div className="space-y-3">
          {run.stage_outputs.accepted_discoveries.length === 0 ? (
            <div className="rounded-xl border border-border bg-bg-secondary p-8 text-center text-xs text-text-muted">
              No Stage 2 accepted discoveries for this run.
            </div>
          ) : (
            run.stage_outputs.accepted_discoveries.map((a) => (
              <article
                key={a.discovery_id}
                className="rounded-xl border border-border bg-bg-secondary p-5 space-y-2.5"
              >
                <div className="text-xs font-mono text-text-muted">
                  {a.discovery_id} · {a.category} · {a.subcategory}
                </div>
                <p className="text-sm font-medium text-text-primary">
                  {a.approved_factual_statement}
                </p>
                <p className="text-xs text-text-secondary">
                  Verification basis: {a.verification_basis}
                </p>
                <div className="pt-2 border-t border-border-light space-y-1">
                  {a.evidence.map((ev, i) => (
                    <div key={`${ev.url}-${i}`} className="text-xs text-text-muted flex items-start justify-between gap-3">
                      <span className="truncate">
                        {ev.publisher} — {ev.specific_support}
                      </span>
                      {isSafeExternalUrl(ev.url) && (
                        <a
                          href={ev.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-info shrink-0 hover:underline inline-flex items-center gap-1"
                        >
                          Source <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  ))}
                </div>
              </article>
            ))
          )}
        </div>
      )}

      {/* Stage 3 & Stage 4: Drafts / Edited */}
      {(tab === 3 || tab === 4) && (
        <div className="space-y-3">
          {(tab === 3
            ? run.stage_outputs.draft_questions
            : run.stage_outputs.edited_questions
          ).length === 0 ? (
            <div className="rounded-xl border border-border bg-bg-secondary p-8 text-center text-xs text-text-muted">
              No Stage {tab} items recorded.
            </div>
          ) : (
            (tab === 3
              ? run.stage_outputs.draft_questions
              : run.stage_outputs.edited_questions
            ).map((q) => (
              <article
                key={q.draft_id}
                className="rounded-xl border border-border bg-bg-secondary p-5 space-y-3"
              >
                <div className="text-xs font-mono text-text-muted">
                  {q.draft_id} · {q.category} · {q.subcategory} · {q.difficulty}
                </div>
                <p className="text-sm font-medium text-text-primary">{q.question}</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {q.choices.map((c, idx) => (
                    <div
                      key={idx}
                      className={`px-3 py-2 rounded-lg border ${
                        idx === q.correctIndex
                          ? 'border-success/50 text-success bg-bg-primary font-medium'
                          : 'border-border-light text-text-secondary bg-bg-primary'
                      }`}
                    >
                      {String.fromCharCode(65 + idx)}. {c}
                    </div>
                  ))}
                </div>
                <p className="text-xs text-text-muted">{q.explanation}</p>
              </article>
            ))
          )}
        </div>
      )}

      {/* Stage 5: Styled */}
      {tab === 5 && (
        <div className="space-y-3">
          {run.stage_outputs.styled_questions.length === 0 ? (
            <div className="rounded-xl border border-border bg-bg-secondary p-8 text-center text-xs text-text-muted">
              No Stage 5 styled questions recorded.
            </div>
          ) : (
            run.stage_outputs.styled_questions.map((s) => (
              <article
                key={s.draft_id}
                className="rounded-xl border border-border bg-bg-secondary p-5 space-y-3"
              >
                <div className="text-xs font-mono text-text-muted">
                  {s.draft_id} · {s.category} · {s.difficulty}
                </div>
                {s.presentation.hostLeadIn && (
                  <p className="text-xs italic text-info">{s.presentation.hostLeadIn}</p>
                )}
                <p className="text-sm font-medium text-text-primary">
                  {s.presentation.questionStyled}
                </p>
                <p className="text-xs text-text-secondary">
                  {s.presentation.explanationStyled}
                </p>
                <div className="text-xs text-text-muted space-y-1 pt-2 border-t border-border-light">
                  <div className="font-medium text-text-secondary">Wrong-answer quips:</div>
                  {s.presentation.wrongAnswerQuips.map((quip, idx) => (
                    <div key={idx}>• {quip}</div>
                  ))}
                </div>
              </article>
            ))
          )}
        </div>
      )}

      {/* Stage 6: Approved */}
      {tab === 6 && (
        <div className="space-y-3">
          {run.stage_outputs.approved_questions.length === 0 ? (
            <div className="rounded-xl border border-border bg-bg-secondary p-8 text-center text-xs text-text-muted">
              No finally approved questions in this run.
            </div>
          ) : (
            run.stage_outputs.approved_questions.map((q) => (
              <article
                key={q.id}
                className="rounded-xl border border-border bg-bg-secondary p-5 space-y-3"
              >
                <div className="flex items-center justify-between gap-2 text-xs text-text-muted">
                  <span className="font-mono">
                    {q.category} · {q.subcategory} · {q.difficulty}
                  </span>
                  <span className="font-mono text-success">{q.status}</span>
                </div>
                {q.presentation.hostLeadIn && (
                  <p className="text-xs italic text-info">{q.presentation.hostLeadIn}</p>
                )}
                <h3 className="text-sm font-semibold text-text-primary">
                  {q.presentation.questionStyled}
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {q.choices.map((c, idx) => (
                    <div
                      key={idx}
                      className={`px-3 py-2 rounded-lg border ${
                        idx === q.correctIndex
                          ? 'border-success/50 text-success bg-bg-primary font-medium'
                          : 'border-border-light text-text-secondary bg-bg-primary'
                      }`}
                    >
                      {String.fromCharCode(65 + idx)}. {c}
                    </div>
                  ))}
                </div>
                <p className="text-xs text-text-secondary">{q.presentation.explanationStyled}</p>
                <div className="text-[11px] font-mono text-text-muted">ID: {q.id}</div>
              </article>
            ))
          )}
        </div>
      )}

      {/* Rejections Log (explicitly separated from accepted outputs) */}
      {tab === 'rejections' && (
        <div className="space-y-2.5">
          {run.internal_rejections.length === 0 ? (
            <div className="rounded-xl border border-border bg-bg-secondary p-8 text-center text-xs text-text-muted">
              No internal rejections recorded in this run.
            </div>
          ) : (
            run.internal_rejections.map((rej, idx) => (
              <div
                key={`${rej.item_id}-${idx}`}
                className="rounded-xl border border-border bg-bg-secondary p-4 space-y-1 text-xs"
              >
                <div className="font-mono text-warning">
                  Stage {rej.stage} · {rej.item_id}
                </div>
                <div className="text-text-primary font-medium">{rej.summary}</div>
                <div className="text-text-muted">{rej.reason}</div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
