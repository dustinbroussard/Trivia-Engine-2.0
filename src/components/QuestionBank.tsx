import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  Eye,
  Gamepad2,
  Search,
  Upload,
  X,
} from 'lucide-react';
import {
  OFFICIAL_CATEGORIES,
  type Difficulty,
  type PublicGameQuestion,
  type QuestionProvenance,
} from '../shared/types';
import {
  exportQuestionsJson,
  fetchQuestionProvenance,
  fetchQuestions,
  importQuestionsJson,
  isSafeExternalUrl,
} from '../lib/api';
import { PlayArena } from './PlayArena';

interface QuestionBankProps {
  onGoToPipeline: () => void;
  onRefreshOverview: () => void;
}

export function QuestionBank({
  onGoToPipeline,
  onRefreshOverview,
}: QuestionBankProps) {
  const [questions, setQuestions] = useState<PublicGameQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [subcategoryFilter, setSubcategoryFilter] = useState('');
  const [difficultyFilter, setDifficultyFilter] = useState<'all' | Difficulty>('all');
  const [sortBy, setSortBy] = useState<'newest' | 'category' | 'difficulty'>('newest');
  const [search, setSearch] = useState('');
  const [showStyledView, setShowStyledView] = useState(true);
  const [playPreviewOpen, setPlayPreviewOpen] = useState(false);

  const [selectedQuestion, setSelectedQuestion] = useState<PublicGameQuestion | null>(null);
  const [provenance, setProvenance] = useState<QuestionProvenance | null>(null);
  const [provenanceLoading, setProvenanceLoading] = useState(false);

  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  async function loadQuestions() {
    setLoading(true);
    try {
      const list = await fetchQuestions({
        category: categoryFilter === 'All' ? undefined : categoryFilter,
        subcategory: subcategoryFilter.trim() || undefined,
        difficulty: difficultyFilter === 'all' ? undefined : difficultyFilter,
        search: search.trim() || undefined,
        sort: sortBy,
      });
      setQuestions(list);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadQuestions();
  }, [categoryFilter, subcategoryFilter, difficultyFilter, sortBy, search]);

  const subcategories = useMemo(() => {
    const set = new Set<string>();
    for (const q of questions) {
      if (q.subcategory) set.add(q.subcategory);
    }
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [questions]);

  async function handleOpenInspect(q: PublicGameQuestion) {
    setSelectedQuestion(q);
    setProvenance(null);
    setProvenanceLoading(true);
    try {
      const prov = await fetchQuestionProvenance(q.id);
      setProvenance(prov);
    } catch {
      setProvenance(null);
    } finally {
      setProvenanceLoading(false);
    }
  }

  async function handleExport(format: 'array' | 'mapping') {
    try {
      const payload = await exportQuestionsJson({
        category: categoryFilter === 'All' ? undefined : categoryFilter,
        format,
      });
      const blob = new Blob([JSON.stringify(payload, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download =
        format === 'mapping'
          ? `trivia-pack-mapping-${new Date().toISOString().slice(0, 10)}.json`
          : `trivia-pack-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Export failed.');
    }
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    setImportStatus(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      const res = await importQuestionsJson(parsed);
      setImportStatus(
        `Imported ${res.importedCount} question(s) (${res.skippedDuplicates} duplicate(s) skipped, ${res.invalidCount} invalid).`,
      );
      await loadQuestions();
      onRefreshOverview();
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Failed to parse JSON file.');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  if (playPreviewOpen) {
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-text-primary">
              Game-Ready Preview Mode
            </h2>
            <p className="text-xs text-text-muted">
              Verify approved styling, choices, and wrong-answer quips interactively.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPlayPreviewOpen(false)}
            className="px-3.5 py-2 rounded-lg border border-border bg-bg-secondary hover:bg-bg-hover text-xs font-medium text-text-primary"
          >
            Back to Question Bank
          </button>
        </div>
        <PlayArena onGoToPipeline={onGoToPipeline} />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <section className="rounded-xl border border-border bg-bg-secondary p-5 space-y-4">
        <div className="flex items-center justify-between gap-4 flex-wrap">
          <div className="flex items-center gap-3 flex-wrap flex-1">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Search questions"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search questions, explanations, tags..."
                className="w-full h-9 pl-9 pr-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary placeholder:text-text-muted"
              />
            </div>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              aria-label="Filter by category"
              className="h-9 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary"
            >
              <option value="All">All Categories</option>
              {OFFICIAL_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>

            <select
              value={subcategoryFilter}
              onChange={(e) => setSubcategoryFilter(e.target.value)}
              aria-label="Filter by subcategory"
              className="h-9 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary"
            >
              <option value="">All Subcategories</option>
              {subcategories.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
            </select>

            <select
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value as 'all' | Difficulty)}
              aria-label="Filter by difficulty"
              className="h-9 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary"
            >
              <option value="all">All Difficulties</option>
              <option value="easy">easy</option>
              <option value="medium">medium</option>
              <option value="hard">hard</option>
            </select>

            <select
              value={sortBy}
              onChange={(e) =>
                setSortBy(e.target.value as 'newest' | 'category' | 'difficulty')
              }
              aria-label="Sort questions"
              className="h-9 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary"
            >
              <option value="newest">Sort: Newest</option>
              <option value="category">Sort: Category</option>
              <option value="difficulty">Sort: Difficulty</option>
            </select>
          </div>
        </div>

        <div className="pt-3 border-t border-border-light flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => setShowStyledView((s) => !s)}
              className="px-3 py-1.5 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-text-primary"
            >
              Surface: {showStyledView ? 'Styled Presentation' : 'Canonical Text'}
            </button>
            <button
              type="button"
              onClick={() => setPlayPreviewOpen(true)}
              className="px-3 py-1.5 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-text-primary inline-flex items-center gap-1.5"
            >
              <Gamepad2 className="w-3.5 h-3.5" />
              Play Test
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json"
              onChange={handleImportFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="px-3 py-1.5 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs text-text-primary inline-flex items-center gap-1.5"
            >
              <Upload className="w-3.5 h-3.5" />
              Import JSON
            </button>
            <button
              type="button"
              disabled={questions.length === 0}
              onClick={() => handleExport('mapping')}
              className="px-3 py-1.5 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs text-text-secondary inline-flex items-center gap-1.5 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              Export + ID Map
            </button>
            <button
              type="button"
              disabled={questions.length === 0}
              onClick={() => handleExport('array')}
              className="px-3.5 py-1.5 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold hover:opacity-90 inline-flex items-center gap-1.5 disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              Export Game JSON ({questions.length})
            </button>
          </div>
        </div>

        {importStatus && <p className="text-xs text-success">{importStatus}</p>}
        {importError && <p className="text-xs text-danger">{importError}</p>}
      </section>

      {/* Question Table */}
      {loading ? (
        <div className="rounded-xl border border-border bg-bg-secondary p-8 text-center text-xs text-text-muted">
          Loading verified question bank...
        </div>
      ) : questions.length === 0 ? (
        <div className="rounded-xl border border-border bg-bg-secondary p-12 text-center space-y-3">
          <h3 className="text-base font-semibold text-text-primary">No Approved Questions</h3>
          <p className="text-xs text-text-muted max-w-md mx-auto">
            Only questions passing Stage 6 enter the approved bank. Run a pipeline batch or import an existing trivia pack JSON.
          </p>
          <button
            type="button"
            onClick={onGoToPipeline}
            className="px-4 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold hover:opacity-90"
          >
            Go to Pipeline Controls
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          {questions.map((q) => (
            <article
              key={q.id}
              className="rounded-xl border border-border bg-bg-secondary p-5 space-y-3"
            >
              <div className="flex items-center justify-between gap-3 flex-wrap text-xs text-text-muted">
                <div>
                  <span className="text-text-primary font-medium">{q.category}</span>
                  {' · '}
                  <span>{q.subcategory}</span>
                  {' · '}
                  <span className="font-mono">{q.difficulty}</span>
                  {' · '}
                  <span className="text-success font-mono">{q.status}</span>
                </div>
                <button
                  type="button"
                  onClick={() => handleOpenInspect(q)}
                  className="text-info hover:underline inline-flex items-center gap-1"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Inspect Provenance & JSON
                </button>
              </div>

              {showStyledView && q.presentation.hostLeadIn && (
                <p className="text-xs italic text-info">{q.presentation.hostLeadIn}</p>
              )}

              <h3 className="text-sm font-semibold text-text-primary leading-snug">
                {showStyledView ? q.presentation.questionStyled : q.question}
              </h3>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                {q.choices.map((choice, idx) => (
                  <div
                    key={idx}
                    className={`px-3 py-2 rounded-lg border flex items-center justify-between gap-2 ${
                      idx === q.correctIndex
                        ? 'border-success/50 bg-bg-primary text-success font-medium'
                        : 'border-border-light bg-bg-primary text-text-secondary'
                    }`}
                  >
                    <span>
                      <span className="font-mono text-text-muted mr-2">
                        {String.fromCharCode(65 + idx)}.
                      </span>
                      {choice}
                    </span>
                    {idx === q.correctIndex && <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />}
                  </div>
                ))}
              </div>

              <p className="text-xs text-text-secondary">
                {showStyledView ? q.presentation.explanationStyled : q.explanation}
              </p>

              <div className="pt-2 border-t border-border-light flex items-center justify-between gap-2 flex-wrap text-[11px] text-text-muted font-mono">
                <span>UUID: {q.id}</span>
                {q.tags.length > 0 && <span>Tags: {q.tags.join(', ')}</span>}
              </div>
            </article>
          ))}
        </div>
      )}

      {/* Provenance Modal */}
      {selectedQuestion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="question-provenance-title"
            className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-2xl border border-border bg-bg-secondary p-6 space-y-5 elevation-modal"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 id="question-provenance-title" className="text-base font-semibold text-text-primary">
                  Question Provenance & Canonical Record
                </h3>
                <p className="text-xs font-mono text-text-muted mt-0.5">
                  {selectedQuestion.id}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close modal"
                onClick={() => setSelectedQuestion(null)}
                className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-bg-hover"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {provenanceLoading ? (
              <p className="text-xs text-text-muted">Loading provenance evidence...</p>
            ) : provenance ? (
              <div className="space-y-3 text-xs">
                <div className="rounded-lg border border-border-light bg-bg-primary p-4 space-y-1.5">
                  <div className="font-mono text-text-muted">
                    Run {provenance.run_id} · Discovery {provenance.discovery_id}
                  </div>
                  <div className="text-text-primary font-medium">
                    {provenance.approved_factual_statement}
                  </div>
                  <div className="text-text-secondary">
                    Basis: {provenance.verification_basis}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="font-medium text-text-secondary">
                    Inspected Evidence Sources ({provenance.evidence.length})
                  </div>
                  {provenance.evidence.map((ev, idx) => (
                    <div
                      key={idx}
                      className="rounded-lg border border-border-light bg-bg-primary p-3 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-text-primary">
                          {ev.publisher} — {ev.title}
                        </span>
                        {isSafeExternalUrl(ev.url) && (
                          <a
                            href={ev.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-info hover:underline inline-flex items-center gap-1 shrink-0"
                          >
                            Open <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                      <p className="text-text-muted">{ev.specific_support}</p>
                      <div className="text-[11px] font-mono text-text-muted">
                        Directly inspected: {ev.directly_inspected ? 'yes' : 'no'}
                        {ev.content_hash ? ` · sha256:${ev.content_hash.slice(0, 12)}` : ''}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <p className="text-xs text-text-muted">
                No external provenance attached (imported record).
              </p>
            )}

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-text-secondary">
                Exported Part 9 JSON Object
              </div>
              <pre className="rounded-lg border border-border-light bg-bg-primary p-3 text-[11px] font-mono text-text-secondary overflow-x-auto">
                {JSON.stringify(selectedQuestion, null, 2)}
              </pre>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
