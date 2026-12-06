import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Lock, RefreshCw, Search, Wrench, X } from 'lucide-react';
import type { OpenRouterModelInfo } from '../shared/types';

interface ModelSelectorProps {
  models: OpenRouterModelInfo[];
  loading: boolean;
  error: string | null;
  value: string;
  freeOnlyLocked?: boolean;
  disabled?: boolean;
  compact?: boolean;
  onChange: (modelId: string) => void;
  onRefresh: () => void;
}

function formatPricePerMillion(raw: string): string {
  const perToken = Number(raw);
  if (!Number.isFinite(perToken) || perToken <= 0) return 'Free';
  const perMillion = perToken * 1_000_000;
  if (perMillion < 0.01) return `$${perMillion.toFixed(4)}/1M`;
  return `$${perMillion.toFixed(2)}/1M`;
}

function formatContext(ctx: number): string {
  if (!ctx || ctx <= 0) return '';
  if (ctx >= 1_000_000) return `${(ctx / 1_000_000).toFixed(1)}M ctx`;
  if (ctx >= 1000) return `${Math.round(ctx / 1000)}k ctx`;
  return `${ctx} ctx`;
}

export function ModelSelector({
  models,
  loading,
  error,
  value,
  freeOnlyLocked = true,
  disabled,
  compact = false,
  onChange,
  onRefresh,
}: ModelSelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [freeOnly, setFreeOnly] = useState(freeOnlyLocked);
  const [toolsOnly, setToolsOnly] = useState(false);
  const [highlightIndex, setHighlightIndex] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (freeOnlyLocked) setFreeOnly(true);
  }, [freeOnlyLocked]);

  const selectedModel = useMemo(
    () => models.find((m) => m.id === value) ?? null,
    [models, value],
  );

  const freeCount = useMemo(
    () => models.filter((m) => m.is_free).length,
    [models],
  );

  const filteredModels = useMemo(() => {
    const q = search.trim().toLowerCase();
    return models.filter((m) => {
      if ((freeOnly || freeOnlyLocked) && !m.is_free) return false;
      if (toolsOnly && !m.supports_tools) return false;
      if (!q) return true;
      return m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q);
    });
  }, [models, search, freeOnly, freeOnlyLocked, toolsOnly]);

  useEffect(() => {
    setHighlightIndex(0);
  }, [search, freeOnly, toolsOnly, open]);

  useEffect(() => {
    if (!open) return;
    const timer = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);

    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [open]);

  function handleSelect(modelId: string) {
    onChange(modelId);
    setOpen(false);
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!open) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      setOpen(false);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightIndex((i) => Math.min(filteredModels.length - 1, i + 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightIndex((i) => Math.max(0, i - 1));
    } else if (e.key === 'Enter' && filteredModels[highlightIndex]) {
      e.preventDefault();
      handleSelect(filteredModels[highlightIndex].id);
    }
  }

  return (
    <div
      ref={containerRef}
      className={`relative ${compact ? 'w-full' : 'min-w-[240px] w-full'}`}
      onKeyDown={handleKeyDown}
    >
      <button
        type="button"
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className={`w-full ${compact ? 'h-9 px-2.5' : 'h-10 px-3'} rounded-lg border border-border bg-bg-primary text-left flex items-center justify-between gap-2 hover:bg-bg-hover disabled:opacity-50`}
      >
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <span className="text-xs sm:text-sm text-text-primary truncate font-mono">
            {selectedModel ? selectedModel.id : value || 'openrouter/free'}
          </span>
          {(selectedModel?.is_free || value === 'openrouter/free' || value.endsWith(':free')) && (
            <span className="text-[11px] shrink-0 font-mono text-success">Free</span>
          )}
        </div>
        <ChevronDown className="w-4 h-4 text-text-muted shrink-0" />
      </button>

      {open && (
        <div className="absolute left-0 right-0 sm:w-[420px] mt-1.5 z-50 rounded-xl border border-border bg-bg-secondary elevation-float overflow-hidden">
          <div className="p-3 border-b border-border-light space-y-2.5 bg-bg-secondary">
            <div className="relative flex items-center">
              <Search className="w-3.5 h-3.5 text-text-muted absolute left-3 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                aria-label="Search OpenRouter models"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search OpenRouter models..."
                className="w-full h-9 pl-8 pr-8 rounded-lg border border-border bg-bg-primary text-xs text-text-primary placeholder:text-text-muted"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 text-text-muted hover:text-text-primary"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-bg-primary border border-border-light">
                {!freeOnlyLocked && (
                  <button
                    type="button"
                    onClick={() => setFreeOnly(false)}
                    className={`px-2 py-1 rounded-md text-xs font-medium tabular-nums whitespace-nowrap ${
                      !freeOnly
                        ? 'bg-bg-tertiary text-text-primary'
                        : 'text-text-muted hover:text-text-primary'
                    }`}
                  >
                    All ({models.length})
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setFreeOnly(true)}
                  className={`px-2 py-1 rounded-md text-xs font-medium tabular-nums whitespace-nowrap inline-flex items-center gap-1 ${
                    freeOnly || freeOnlyLocked
                      ? 'bg-bg-tertiary text-success'
                      : 'text-text-muted hover:text-text-primary'
                  }`}
                >
                  {freeOnlyLocked && <Lock className="w-3 h-3" />}
                  Free Only ({freeCount})
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setToolsOnly((t) => !t)}
                  className={`px-2 py-1 rounded-md border text-xs inline-flex items-center gap-1 whitespace-nowrap ${
                    toolsOnly
                      ? 'border-info text-info bg-bg-tertiary'
                      : 'border-border-light text-text-muted hover:text-text-primary'
                  }`}
                >
                  <Wrench className="w-3 h-3" />
                  Tools Only
                </button>
                <button
                  type="button"
                  onClick={onRefresh}
                  disabled={loading}
                  aria-label="Refresh OpenRouter model catalog"
                  className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-hover disabled:opacity-40"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>
          </div>

          <div
            role="listbox"
            className="max-h-72 overflow-y-auto divide-y divide-border-light bg-bg-primary"
          >
            {loading && models.length === 0 ? (
              <div className="p-6 text-center text-xs text-text-muted">
                Loading OpenRouter model catalog...
              </div>
            ) : error ? (
              <div className="p-5 text-center space-y-2">
                <p className="text-xs text-danger">{error}</p>
                <button
                  type="button"
                  onClick={onRefresh}
                  className="px-3 py-1.5 rounded-md border border-border text-xs text-text-primary hover:bg-bg-hover"
                >
                  Retry
                </button>
              </div>
            ) : filteredModels.length === 0 ? (
              <div className="p-6 text-center text-xs text-text-muted">
                No models match current filters.
              </div>
            ) : (
              filteredModels.map((model, idx) => {
                const isSelected = model.id === value;
                const isHighlighted = idx === highlightIndex;
                const ctxLabel = formatContext(model.context_length);
                return (
                  <button
                    key={model.id}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    onMouseEnter={() => setHighlightIndex(idx)}
                    onClick={() => handleSelect(model.id)}
                    className={`w-full px-3.5 py-2.5 text-left flex items-start justify-between gap-3 ${
                      isHighlighted || isSelected
                        ? 'bg-bg-hover text-text-primary'
                        : 'text-text-secondary hover:bg-bg-hover'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-medium text-text-primary truncate">
                        {model.name}
                      </div>
                      <div className="text-[11px] font-mono text-text-muted truncate mt-0.5">
                        {model.id}
                      </div>
                      <div className="text-[11px] text-text-muted mt-0.5 tabular-nums">
                        {ctxLabel ? `${ctxLabel} · ` : ''}
                        <span className={model.is_free ? 'text-success font-medium' : ''}>
                          {model.is_free
                            ? 'Free'
                            : `${formatPricePerMillion(model.prompt_price)} in`}
                        </span>
                        {' · '}
                        <span>{model.supports_tools ? 'Native Tools' : 'Structured JSON'}</span>
                      </div>
                    </div>
                    {isSelected && <Check className="w-3.5 h-3.5 text-success shrink-0 mt-0.5" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
