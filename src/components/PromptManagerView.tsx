import { useEffect, useState } from 'react';
import { History, RotateCcw, Save } from 'lucide-react';
import type { StageNumber, StagePromptRecord } from '../shared/types';
import { fetchPrompts, restorePrompt, savePrompt } from '../lib/api';

export function PromptManagerView() {
  const [prompts, setPrompts] = useState<StagePromptRecord[]>([]);
  const [selectedStage, setSelectedStage] = useState<StageNumber>(1);
  const [draftContent, setDraftContent] = useState('');
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const list = await fetchPrompts();
      setPrompts(list);
      const current = list.find((p) => p.stage === selectedStage) ?? list[0];
      if (current) setDraftContent(current.content);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load stage prompts.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, []);

  const currentPrompt = prompts.find((p) => p.stage === selectedStage) ?? null;

  function handleSelectStage(stage: StageNumber) {
    setSelectedStage(stage);
    setFeedback(null);
    setError(null);
    const match = prompts.find((p) => p.stage === stage);
    if (match) setDraftContent(match.content);
  }

  async function handleSave() {
    setSaving(true);
    setFeedback(null);
    setError(null);
    try {
      const updated = await savePrompt(selectedStage, draftContent, note);
      setPrompts((prev) => prev.map((p) => (p.stage === selectedStage ? updated : p)));
      setDraftContent(updated.content);
      setNote('');
      setFeedback(`Saved Stage ${selectedStage} prompt (v${updated.version} · ${updated.hash}).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save prompt.');
    } finally {
      setSaving(false);
    }
  }

  async function handleRestore(version: number) {
    setSaving(true);
    setFeedback(null);
    setError(null);
    try {
      const updated = await restorePrompt(selectedStage, version);
      setPrompts((prev) => prev.map((p) => (p.stage === selectedStage ? updated : p)));
      setDraftContent(updated.content);
      setFeedback(`Restored Stage ${selectedStage} from v${version} as v${updated.version}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to restore prompt version.');
    } finally {
      setSaving(false);
    }
  }

  if (loading && prompts.length === 0) {
    return (
      <div className="rounded-xl border border-border bg-bg-secondary p-8 text-xs text-text-muted">
        Loading modular stage prompt files...
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Stage Tabs */}
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
        {prompts.map((p) => (
          <button
            key={p.stage}
            type="button"
            onClick={() => handleSelectStage(p.stage)}
            className={`px-3 py-2 rounded-lg border text-xs font-medium whitespace-nowrap ${
              selectedStage === p.stage
                ? 'border-accent-primary bg-bg-tertiary text-text-primary'
                : 'border-border-light bg-bg-secondary text-text-muted hover:text-text-primary'
            }`}
          >
            Stage {p.stage} · v{p.version}
          </button>
        ))}
      </div>

      {currentPrompt && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Markdown Editor */}
          <section className="lg:col-span-2 rounded-xl border border-border bg-bg-secondary p-6 space-y-4">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div>
                <h2 className="text-base font-semibold text-text-primary">
                  {currentPrompt.title}
                </h2>
                <p className="text-xs font-mono text-text-muted mt-0.5">
                  server/prompts/{currentPrompt.filename} · v{currentPrompt.version} · sha:
                  {currentPrompt.hash}
                </p>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={handleSave}
                className="px-4 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                {saving ? 'Saving...' : 'Save New Version'}
              </button>
            </div>

            <input
              type="text"
              aria-label="Prompt version change note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Optional change note for version history..."
              className="w-full h-9 px-3 rounded-lg border border-border bg-bg-primary text-xs text-text-primary placeholder:text-text-muted"
            />

            <textarea
              aria-label="Prompt content"
              value={draftContent}
              onChange={(e) => setDraftContent(e.target.value)}
              rows={20}
              spellCheck={false}
              className="w-full p-4 rounded-lg border border-border bg-bg-primary text-xs font-mono text-text-primary leading-relaxed resize-y"
            />

            {feedback && <p className="text-xs text-success">{feedback}</p>}
            {error && <p className="text-xs text-danger">{error}</p>}
          </section>

          {/* Version History */}
          <section className="rounded-xl border border-border bg-bg-secondary p-5 space-y-3">
            <h3 className="text-sm font-semibold text-text-primary flex items-center gap-2">
              <History className="w-4 h-4 text-text-muted" />
              Version History
            </h3>
            <div className="divide-y divide-border-light max-h-[540px] overflow-y-auto">
              {currentPrompt.history.map((v) => (
                <div key={v.version} className="py-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-text-primary">
                      v{v.version} · {v.hash}
                    </span>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => handleRestore(v.version)}
                      className="text-info hover:underline inline-flex items-center gap-1"
                    >
                      <RotateCcw className="w-3 h-3" />
                      Restore
                    </button>
                  </div>
                  {v.note && <div className="text-text-secondary">{v.note}</div>}
                  <div className="text-[11px] text-text-muted tabular-nums">
                    {new Date(v.updated_at).toLocaleString()}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
