import { useEffect, useState } from 'react';
import { Lock, Save } from 'lucide-react';
import type {
  EngineSettings,
  ModelRequestRecord,
  OpenRouterModelInfo,
  StageModelMap,
  StageNumber,
} from '../shared/types';
import { fetchModelRequests, saveSettings } from '../lib/api';
import { ModelSelector } from './ModelSelector';

interface ModelSettingsViewProps {
  settings: EngineSettings | null;
  models: OpenRouterModelInfo[];
  modelsLoading: boolean;
  modelsError: string | null;
  onRefreshModels: () => void;
  onSettingsUpdated: (next: EngineSettings) => void;
}

const STAGE_NAMES: Record<StageNumber, string> = {
  1: 'Stage 1 · Discovery Researcher',
  2: 'Stage 2 · Independent Verifier',
  3: 'Stage 3 · Question Writer',
  4: 'Stage 4 · Adversarial Editor',
  5: 'Stage 5 · Styling & Humor',
  6: 'Stage 6 · Final Audit & Ledger',
};

export function ModelSettingsView({
  settings,
  models,
  modelsLoading,
  modelsError,
  onRefreshModels,
  onSettingsUpdated,
}: ModelSettingsViewProps) {
  const [defaultModel, setDefaultModel] = useState('openrouter/free');
  const [stageModels, setStageModels] = useState<StageModelMap>({
    1: 'openrouter/free',
    2: 'openrouter/free',
    3: 'openrouter/free',
    4: 'openrouter/free',
    5: 'openrouter/free',
    6: 'openrouter/free',
  });
  const [manualModelId, setManualModelId] = useState('');
  const [maxModelRetries, setMaxModelRetries] = useState(2);
  const [allowPaidModels, setAllowPaidModels] = useState(false);
  const [freeModelsOnly, setFreeModelsOnly] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [requests, setRequests] = useState<ModelRequestRecord[]>([]);

  useEffect(() => {
    if (settings) {
      setDefaultModel(settings.default_model);
      setStageModels(settings.stage_models);
      setMaxModelRetries(settings.max_model_retries);
      setAllowPaidModels(settings.allow_paid_models);
      setFreeModelsOnly(settings.free_models_only);
    }
  }, [settings]);

  useEffect(() => {
    void fetchModelRequests(50)
      .then(setRequests)
      .catch(() => undefined);
  }, []);

  const freeOnlyLocked = freeModelsOnly || !allowPaidModels;

  function applyDefaultToAllStages(modelId: string) {
    setDefaultModel(modelId);
    setStageModels({
      1: modelId,
      2: modelId,
      3: modelId,
      4: modelId,
      5: modelId,
      6: modelId,
    });
  }

  async function handleSave() {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await saveSettings({
        default_model: defaultModel,
        stage_models: stageModels,
        max_model_retries: maxModelRetries,
        allow_paid_models: allowPaidModels,
        free_models_only: allowPaidModels ? freeModelsOnly : true,
      });
      onSettingsUpdated(res.settings);
      setFeedback('Model configuration saved.');
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Unable to save model settings.');
    } finally {
      setSaving(false);
    }
  }

  function handleApplyManualId() {
    const clean = manualModelId.trim();
    if (!clean) return;
    applyDefaultToAllStages(clean);
    setManualModelId('');
  }

  return (
    <div className="space-y-6">
      {/* Default & Zero-Cost Guard */}
      <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-5">
        <div className="flex items-start justify-between gap-4 flex-wrap">
          <div>
            <h2 className="text-base font-semibold text-text-primary">
              OpenRouter Models & Zero-Cost Guard
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Runtime inference is strictly routed through OpenRouter. Free models only mode blocks paid models before any API call is sent.
            </p>
          </div>
          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="px-4 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
          >
            <Save className="w-3.5 h-3.5" />
            {saving ? 'Saving...' : 'Save Model Settings'}
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-text-secondary block">
              Default Model (Quick-apply to all 6 stages)
            </label>
            <div className="flex items-center gap-2">
              <ModelSelector
                models={models}
                loading={modelsLoading}
                error={modelsError}
                value={defaultModel}
                freeOnlyLocked={freeOnlyLocked}
                onChange={setDefaultModel}
                onRefresh={onRefreshModels}
              />
              <button
                type="button"
                onClick={() => applyDefaultToAllStages(defaultModel)}
                className="h-10 px-3 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs text-text-primary whitespace-nowrap"
              >
                Apply to All
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="manual-model-id" className="text-xs font-medium text-text-secondary block">
              Manual Model ID Entry
            </label>
            <div className="flex items-center gap-2">
              <input
                id="manual-model-id"
                type="text"
                value={manualModelId}
                onChange={(e) => setManualModelId(e.target.value)}
                placeholder="e.g., meta-llama/llama-3.3-70b-instruct:free"
                className="flex-1 h-10 px-3 rounded-lg border border-border bg-bg-primary text-xs font-mono text-text-primary"
              />
              <button
                type="button"
                onClick={handleApplyManualId}
                className="h-10 px-3 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs text-text-primary whitespace-nowrap"
              >
                Set All Stages
              </button>
            </div>
          </div>
        </div>

        <div className="pt-4 border-t border-border-light grid grid-cols-1 sm:grid-cols-3 gap-4 items-center text-xs">
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={freeModelsOnly}
              disabled={!allowPaidModels}
              onChange={(e) => setFreeModelsOnly(e.target.checked)}
              className="rounded border-border"
            />
            <span className="text-text-primary inline-flex items-center gap-1">
              <Lock className="w-3.5 h-3.5 text-success" />
              Free Models Only (Zero-Cost Lock)
            </span>
          </label>

          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={allowPaidModels}
              onChange={(e) => {
                setAllowPaidModels(e.target.checked);
                if (!e.target.checked) setFreeModelsOnly(true);
              }}
              className="rounded border-border"
            />
            <span className="text-text-secondary">
              Explicitly Allow Paid Models Override
            </span>
          </label>

          <div className="flex items-center gap-2">
            <span className="text-text-muted">Max Model Retries:</span>
            <input
              type="number"
              min={0}
              max={5}
              value={maxModelRetries}
              onChange={(e) =>
                setMaxModelRetries(Math.min(5, Math.max(0, Number(e.target.value) || 0)))
              }
              className="w-20 h-9 px-2.5 rounded-lg border border-border bg-bg-primary text-xs tabular-nums text-text-primary"
            />
          </div>
        </div>

        {feedback && <p className="text-xs text-success">{feedback}</p>}
      </section>

      {/* Per-Stage Model Assignment */}
      <section className="rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
        <h3 className="text-sm font-semibold text-text-primary">
          Per-Stage Model Assignment
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {([1, 2, 3, 4, 5, 6] as const).map((s) => (
            <div key={s} className="space-y-1.5">
              <label className="text-xs text-text-secondary block">{STAGE_NAMES[s]}</label>
              <ModelSelector
                models={models}
                loading={modelsLoading}
                error={modelsError}
                value={stageModels[s]}
                freeOnlyLocked={freeOnlyLocked}
                compact
                onChange={(val) =>
                  setStageModels((prev) => ({
                    ...prev,
                    [s]: val,
                  }))
                }
                onRefresh={onRefreshModels}
              />
            </div>
          ))}
        </div>
      </section>

      {/* Recent Model Requests Log */}
      <section className="rounded-xl border border-border bg-bg-secondary overflow-hidden">
        <div className="px-5 py-3.5 border-b border-border-light flex items-center justify-between">
          <h3 className="text-sm font-semibold text-text-primary">
            OpenRouter Request History
          </h3>
          <button
            type="button"
            onClick={() =>
              void fetchModelRequests(50)
                .then(setRequests)
                .catch(() => undefined)
            }
            className="text-xs text-info hover:underline"
          >
            Refresh Log
          </button>
        </div>

        {requests.length === 0 ? (
          <div className="p-6 text-xs text-text-muted">
            No OpenRouter inference calls logged yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-border-light text-text-muted bg-bg-primary">
                  <th className="py-2.5 px-4 font-medium">Time</th>
                  <th className="py-2.5 px-4 font-medium">Stage</th>
                  <th className="py-2.5 px-4 font-medium">Model</th>
                  <th className="py-2.5 px-4 font-medium">Method</th>
                  <th className="py-2.5 px-4 font-medium">Status</th>
                  <th className="py-2.5 px-4 font-medium text-right">Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-light">
                {requests.map((r) => (
                  <tr key={r.id} className="hover:bg-bg-hover/40">
                    <td className="py-2.5 px-4 text-text-muted whitespace-nowrap tabular-nums">
                      {new Date(r.created_at).toLocaleTimeString()}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-text-secondary">
                      {r.stage ? `S${r.stage}` : '—'}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-text-primary truncate max-w-[240px]">
                      {r.model}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-text-muted">
                      {r.interaction_method}
                    </td>
                    <td
                      className={`py-2.5 px-4 font-medium ${
                        r.status === 'success'
                          ? 'text-success'
                          : r.status === 'rate_limited'
                            ? 'text-warning'
                            : 'text-danger'
                      }`}
                    >
                      {r.status}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-right text-text-muted">
                      {r.latency_ms} ms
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
