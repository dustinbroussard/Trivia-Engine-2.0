import { useEffect, useState } from 'react';
import { AlertCircle, Check, Search, ShieldCheck } from 'lucide-react';
import {
  OFFICIAL_CATEGORIES,
  type FactLedgerEntry,
  type LedgerDuplicateCheckResult,
} from '../shared/types';
import { checkLedgerDuplicate, fetchLedger } from '../lib/api';

interface FactLedgerProps {
  onGoToPipeline: () => void;
}

export function FactLedger({ onGoToPipeline }: FactLedgerProps) {
  const [entries, setEntries] = useState<FactLedgerEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [categoryFilter, setCategoryFilter] = useState('All');
  const [search, setSearch] = useState('');

  // Live duplicate checker state
  const [candidateFact, setCandidateFact] = useState('');
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<LedgerDuplicateCheckResult | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  async function loadEntries() {
    setLoading(true);
    try {
      const list = await fetchLedger({
        category: categoryFilter === 'All' ? undefined : categoryFilter,
        search: search.trim() || undefined,
      });
      setEntries(list);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadEntries();
  }, [categoryFilter, search]);

  async function handleCheckDuplicate(e: React.FormEvent) {
    e.preventDefault();
    setCheckError(null);
    setCheckResult(null);
    if (candidateFact.trim().length < 5) {
      setCheckError('Enter a factual statement of at least 5 characters.');
      return;
    }
    setChecking(true);
    try {
      const result = await checkLedgerDuplicate({ fact_statement: candidateFact.trim() });
      setCheckResult(result);
    } catch (err) {
      setCheckError(err instanceof Error ? err.message : 'Unable to check statement.');
    } finally {
      setChecking(false);
    }
  }

  return (
    <div className="space-y-8">
      {/* Pre-Submission Duplicate Guard Checker */}
      <section className="border border-border bg-bg-secondary rounded-xl p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-text-primary">
            Duplicate Proposition Check
          </h2>
          <p className="text-xs text-text-muted">
            Test any candidate factual statement against the persistent ledger using normalized
            lexical and semantic overlap matching.
          </p>
        </div>

        <form onSubmit={handleCheckDuplicate} className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            aria-label="Check a factual statement against the ledger"
            value={candidateFact}
            onChange={(e) => setCandidateFact(e.target.value)}
            placeholder="e.g., Nintendo was founded in Kyoto in 1889 as a hanafuda playing card maker."
            className="flex-1 h-10 px-3.5 rounded-lg border border-border bg-bg-primary text-sm text-text-primary placeholder:text-text-muted"
          />
          <button
            type="submit"
            disabled={checking}
            className="h-10 px-4 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold hover:opacity-90 whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            {checking ? 'Checking...' : 'Check Against Ledger'}
          </button>
        </form>

        {checkError && (
          <div className="text-xs text-danger flex items-center gap-1.5">
            <AlertCircle className="w-3.5 h-3.5" />
            <span>{checkError}</span>
          </div>
        )}

        {checkResult && (
          <div className="p-4 rounded-lg border border-border-light bg-bg-primary space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                {checkResult.classification === 'NOVEL' ? (
                  <Check className="w-4 h-4 text-success" />
                ) : checkResult.classification === 'RELATED' ? (
                  <ShieldCheck className="w-4 h-4 text-warning" />
                ) : (
                  <AlertCircle className="w-4 h-4 text-danger" />
                )}
                <span
                  className={`font-semibold ${
                    checkResult.classification === 'NOVEL'
                      ? 'text-success'
                      : checkResult.classification === 'RELATED'
                        ? 'text-warning'
                        : 'text-danger'
                  }`}
                >
                  Classification: {checkResult.classification}
                </span>
              </div>
              <span className="font-mono tabular-nums text-text-muted">
                Peak similarity: {(checkResult.similarity * 100).toFixed(0)}%
              </span>
            </div>

            {checkResult.matched_entries.length > 0 ? (
              <div className="space-y-1.5 pt-1 border-t border-border-light">
                {checkResult.matched_entries.map((m) => (
                  <div key={m.entry.id} className="text-xs text-text-secondary space-y-0.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-text-muted">{m.entry.id}</span>
                      <span className="font-mono tabular-nums text-text-muted">
                        {(m.similarity * 100).toFixed(0)}% · {m.reason}
                      </span>
                    </div>
                    <p className="text-text-primary">{m.entry.fact_statement}</p>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-text-muted">
                No overlapping propositions found in the permanent ledger.
              </p>
            )}
          </div>
        )}
      </section>

      {/* Ledger Table & Filters */}
      <section className="border border-border bg-bg-secondary rounded-xl overflow-hidden">
        <div className="p-5 border-b border-border-light flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              aria-label="Search ledger entries"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search normalized facts, entities, or question IDs..."
              className="w-full h-10 pl-9 pr-3 rounded-lg border border-border bg-bg-primary text-sm text-text-primary placeholder:text-text-muted"
            />
          </div>

          <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-bg-primary border border-border-light">
            {(['All', ...OFFICIAL_CATEGORIES] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 ${
                  categoryFilter === cat
                    ? 'bg-bg-tertiary text-text-primary'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        </div>

        <div className="px-6 py-3 border-b border-border-light flex items-center justify-between text-xs text-text-muted">
          <span>Permanent Fact-Usage Ledger (Updated Only Upon Stage 6 Approval)</span>
          <span className="font-mono tabular-nums">
            {entries.length} {entries.length === 1 ? 'entry' : 'entries'}
          </span>
        </div>

        {loading ? (
          <div className="p-6 space-y-3">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-14 rounded-lg bg-bg-tertiary/50 animate-pulse" />
            ))}
          </div>
        ) : entries.length === 0 ? (
          <div className="p-12 text-center space-y-3">
            <h3 className="text-base font-semibold text-text-primary">
              Persistent ledger is empty
            </h3>
            <p className="text-sm text-text-muted max-w-md mx-auto">
              Approved facts are recorded here atomically when Stage 6 promotes a question into
              the bank, preventing future runs from reusing the same underlying claim.
            </p>
            <button
              type="button"
              onClick={onGoToPipeline}
              className="mt-2 px-4 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold hover:opacity-90"
            >
              Open Pipeline Studio
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-border-light text-xs text-text-muted">
                  <th className="py-3 px-6 font-medium whitespace-nowrap">Ledger ID</th>
                  <th className="py-3 px-4 font-medium">Normalized Fact Statement</th>
                  <th className="py-3 px-4 font-medium whitespace-nowrap">Category</th>
                  <th className="py-3 px-4 font-medium whitespace-nowrap">Question Ref</th>
                  <th className="py-3 px-6 font-medium text-right whitespace-nowrap">Approved</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-light text-sm">
                {entries.map((entry) => (
                  <tr key={entry.id} className="hover:bg-bg-hover/40">
                    <td className="py-3.5 px-6 align-top font-mono text-xs text-text-muted whitespace-nowrap tabular-nums">
                      {entry.id}
                    </td>
                    <td className="py-3.5 px-4 align-top space-y-1">
                      <p className="text-text-primary leading-snug">{entry.fact_statement}</p>
                      <div className="text-xs text-text-muted">
                        {entry.subcategory}
                        {entry.subject_entities.length > 0 && (
                          <> · Entities: {entry.subject_entities.join(', ')}</>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 align-top text-xs text-text-secondary whitespace-nowrap">
                      {entry.category}
                    </td>
                    <td className="py-3.5 px-4 align-top font-mono text-xs text-text-secondary whitespace-nowrap tabular-nums">
                      {entry.question_id}
                    </td>
                    <td className="py-3.5 px-6 align-top font-mono text-xs text-text-muted text-right whitespace-nowrap tabular-nums">
                      {new Date(entry.approved_at).toLocaleDateString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
