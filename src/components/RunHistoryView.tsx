import { ArrowRight } from 'lucide-react';
import type { PipelineRun } from '../shared/types';

interface RunHistoryViewProps {
  runs: PipelineRun[];
  onInspectRun: (run: PipelineRun) => void;
}

export function RunHistoryView({ runs, onInspectRun }: RunHistoryViewProps) {
  if (runs.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-bg-secondary p-10 text-center space-y-2">
        <h2 className="text-base font-semibold text-text-primary">No Runs Recorded</h2>
        <p className="text-xs text-text-muted">
          Completed, paused, and failed pipeline batches will appear here with prompt versions, models, and provider usage.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-border bg-bg-secondary overflow-hidden">
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="border-b border-border text-text-muted bg-bg-primary">
              <th className="py-3 px-4 font-medium">Run ID</th>
              <th className="py-3 px-4 font-medium">Started</th>
              <th className="py-3 px-4 font-medium">Status</th>
              <th className="py-3 px-4 font-medium">Category</th>
              <th className="py-3 px-4 font-medium">Default Model</th>
              <th className="py-3 px-4 font-medium">Prompts</th>
              <th className="py-3 px-4 font-medium">Activity</th>
              <th className="py-3 px-4 font-medium text-right">Approved</th>
              <th className="py-3 px-4 font-medium text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border-light">
            {runs.map((r) => {
              const statusColor =
                r.status === 'completed'
                  ? 'text-success'
                  : r.status === 'running'
                    ? 'text-info'
                    : r.status === 'paused'
                      ? 'text-warning'
                      : 'text-danger';

              const promptSummary = ([1, 2, 3, 4, 5, 6] as const)
                .map((s) => `S${s}:v${r.prompt_versions?.[s]?.version ?? 1}`)
                .join(' ');

              return (
                <tr key={r.run_id} className="hover:bg-bg-hover/60">
                  <td className="py-3 px-4 font-mono text-text-primary whitespace-nowrap">
                    {r.run_id}
                  </td>
                  <td className="py-3 px-4 text-text-muted whitespace-nowrap tabular-nums">
                    {new Date(r.created_at).toLocaleString()}
                  </td>
                  <td className={`py-3 px-4 font-medium capitalize whitespace-nowrap ${statusColor}`}>
                    {r.status}
                  </td>
                  <td className="py-3 px-4 text-text-secondary whitespace-nowrap">
                    {r.config.target_category}
                  </td>
                  <td className="py-3 px-4 font-mono text-text-secondary max-w-[200px] truncate">
                    {r.config.default_model}
                  </td>
                  <td className="py-3 px-4 font-mono text-[11px] text-text-muted whitespace-nowrap">
                    {promptSummary}
                  </td>
                  <td className="py-3 px-4 text-text-muted whitespace-nowrap tabular-nums">
                    {r.provider_activity.searches_executed}s / {r.provider_activity.pages_fetched}p /{' '}
                    {r.provider_activity.cache_hits}c
                  </td>
                  <td className="py-3 px-4 font-mono tabular-nums text-right text-text-primary">
                    {r.internal_summary.approved_count}
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => onInspectRun(r)}
                      className="text-info hover:underline inline-flex items-center gap-1"
                    >
                      Inspect
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
