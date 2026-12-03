import { useEffect, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  ExternalLink,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import {
  OFFICIAL_CATEGORIES,
  type Difficulty,
  type PlayCategory,
  type PublicGameQuestion,
  type QuestionProvenance,
} from '../shared/types';
import {
  fetchQuestionProvenance,
  fetchQuestions,
  isSafeExternalUrl,
} from '../lib/api';

interface PlayArenaProps {
  onGoToPipeline: () => void;
}

function shuffleQuestions(list: PublicGameQuestion[]): PublicGameQuestion[] {
  const copy = [...list];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function PlayArena({ onGoToPipeline }: PlayArenaProps) {
  const [playCategory, setPlayCategory] = useState<PlayCategory>('Random');
  const [difficulty, setDifficulty] = useState<'all' | Difficulty>('all');
  const [deck, setDeck] = useState<PublicGameQuestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [index, setIndex] = useState(0);
  const [selectedChoice, setSelectedChoice] = useState<number | null>(null);
  const [wrongQuip, setWrongQuip] = useState<string | null>(null);
  const [score, setScore] = useState(0);
  const [answered, setAnswered] = useState(0);
  const [streak, setStreak] = useState(0);
  const [provenance, setProvenance] = useState<QuestionProvenance | null>(null);

  async function loadDeck(cat: PlayCategory, diff: 'all' | Difficulty) {
    setLoading(true);
    setIndex(0);
    setSelectedChoice(null);
    setWrongQuip(null);
    setProvenance(null);
    try {
      const questions = await fetchQuestions({
        category: cat === 'Random' ? undefined : cat,
        difficulty: diff === 'all' ? undefined : diff,
      });
      setDeck(shuffleQuestions(questions));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDeck(playCategory, difficulty);
  }, [playCategory, difficulty]);

  const currentQuestion = deck[index] ?? null;
  const isFinished = !loading && deck.length > 0 && index >= deck.length;

  async function handleSelectChoice(choiceIdx: number) {
    if (!currentQuestion || selectedChoice !== null) return;
    setSelectedChoice(choiceIdx);
    setAnswered((a) => a + 1);
    if (choiceIdx === currentQuestion.correctIndex) {
      setScore((s) => s + 1);
      setStreak((st) => st + 1);
      setWrongQuip(null);
    } else {
      setStreak(0);
      const quips = currentQuestion.presentation?.wrongAnswerQuips ?? [];
      if (quips.length > 0) {
        const picked = quips[choiceIdx % quips.length] ?? quips[0];
        setWrongQuip(picked);
      } else {
        setWrongQuip(null);
      }
    }

    try {
      const prov = await fetchQuestionProvenance(currentQuestion.id);
      setProvenance(prov);
    } catch {
      setProvenance(null);
    }
  }

  function handleNext() {
    setSelectedChoice(null);
    setWrongQuip(null);
    setProvenance(null);
    setIndex((i) => i + 1);
  }

  function handleResetSession() {
    setScore(0);
    setAnswered(0);
    setStreak(0);
    void loadDeck(playCategory, difficulty);
  }

  return (
    <div className="space-y-6">
      {/* Mode Controls & Score Strip */}
      <section className="border border-border bg-bg-secondary rounded-xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs text-text-muted">
            <span>Mode</span>
            <select
              value={playCategory}
              onChange={(e) => setPlayCategory(e.target.value as PlayCategory)}
              className="h-9 px-3 rounded-lg border border-border bg-bg-primary text-sm text-text-primary"
            >
              <option value="Random">Random (All Categories)</option>
              {OFFICIAL_CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </label>

          <label className="flex items-center gap-2 text-xs text-text-muted">
            <span>Difficulty</span>
            <select
              value={difficulty}
              onChange={(e) => setDifficulty(e.target.value as 'all' | Difficulty)}
              className="h-9 px-3 rounded-lg border border-border bg-bg-primary text-sm text-text-primary"
            >
              <option value="all">All Levels</option>
              <option value="easy">Easy</option>
              <option value="medium">Medium</option>
              <option value="hard">Hard</option>
            </select>
          </label>
        </div>

        <div className="flex items-center gap-6 text-xs">
          <div>
            <span className="text-text-muted">Score </span>
            <span className="font-mono font-semibold text-text-primary tabular-nums">
              {score}/{answered}
            </span>
          </div>
          <div>
            <span className="text-text-muted">Streak </span>
            <span className="font-mono font-semibold text-text-primary tabular-nums">
              {streak}
            </span>
          </div>
          <button
            type="button"
            onClick={handleResetSession}
            className="h-9 px-3 rounded-lg border border-border bg-bg-primary hover:bg-bg-hover text-xs font-medium text-text-secondary inline-flex items-center gap-1.5 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            New Round
          </button>
        </div>
      </section>

      {/* Arena Stage */}
      {loading ? (
        <div className="border border-border bg-bg-secondary rounded-xl p-12 text-center text-sm text-text-muted">
          Preparing verified question deck...
        </div>
      ) : deck.length === 0 ? (
        <div className="border border-border bg-bg-secondary rounded-xl p-12 text-center space-y-3">
          <h3 className="text-base font-semibold text-text-primary">
            No verified questions available for this selection
          </h3>
          <p className="text-sm text-text-muted max-w-md mx-auto">
            Run the six-stage pipeline to verify and approve new trivia questions, or switch
            your category filter to Random.
          </p>
          <button
            type="button"
            onClick={onGoToPipeline}
            className="mt-2 px-4 py-2 rounded-lg bg-accent-primary text-bg-primary text-xs font-semibold hover:opacity-90"
          >
            Open Pipeline Studio
          </button>
        </div>
      ) : isFinished ? (
        <div className="border border-border bg-bg-secondary rounded-xl p-12 text-center space-y-4 max-w-xl mx-auto">
          <h3 className="text-xl font-semibold text-text-primary">Round Complete</h3>
          <p className="text-sm text-text-secondary tabular-nums">
            Final score: {score} out of {deck.length} verified questions.
          </p>
          <button
            type="button"
            onClick={handleResetSession}
            className="px-5 py-2.5 rounded-lg bg-accent-primary text-bg-primary text-sm font-semibold hover:opacity-90 inline-flex items-center gap-2"
          >
            <RotateCcw className="w-4 h-4" />
            Play Again
          </button>
        </div>
      ) : currentQuestion ? (
        <article className="border border-border bg-bg-secondary rounded-xl p-6 md:p-8 max-w-3xl mx-auto space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-text-muted">
            <div className="flex flex-wrap items-center gap-2">
              <span>{currentQuestion.category}</span>
              <span aria-hidden="true">·</span>
              <span>{currentQuestion.subcategory}</span>
              <span aria-hidden="true">·</span>
              <span className="capitalize">{currentQuestion.difficulty}</span>
            </div>
            <span className="font-mono tabular-nums">
              Question {index + 1} of {deck.length}
            </span>
          </div>

          <div className="space-y-2">
            {currentQuestion.presentation?.hostLeadIn && (
              <p className="text-xs font-medium text-info">
                {currentQuestion.presentation.hostLeadIn}
              </p>
            )}
            <h2 className="text-xl font-semibold text-text-primary leading-snug">
              {currentQuestion.presentation?.questionStyled || currentQuestion.question}
            </h2>
          </div>

          <div className="grid grid-cols-1 gap-3">
            {currentQuestion.choices.map((choice, idx) => {
              const isSelected = selectedChoice === idx;
              const isCorrect = idx === currentQuestion.correctIndex;
              const hasAnswered = selectedChoice !== null;

              let buttonClass =
                'border-border bg-bg-primary text-text-primary hover:bg-bg-hover';
              if (hasAnswered) {
                if (isCorrect) {
                  buttonClass =
                    'border-success bg-bg-primary text-text-primary font-medium';
                } else if (isSelected) {
                  buttonClass = 'border-danger bg-bg-primary text-danger';
                } else {
                  buttonClass =
                    'border-border-light bg-bg-primary text-text-muted opacity-70';
                }
              }

              return (
                <button
                  key={idx}
                  type="button"
                  disabled={hasAnswered}
                  onClick={() => handleSelectChoice(idx)}
                  className={`w-full px-4 py-3.5 rounded-xl border text-left text-sm flex items-center justify-between gap-3 ${buttonClass}`}
                >
                  <span>
                    <span className="font-mono text-text-muted mr-3">
                      {String.fromCharCode(65 + idx)}.
                    </span>
                    {choice}
                  </span>

                  {hasAnswered && isCorrect && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-success shrink-0">
                      <CheckCircle2 className="w-4 h-4" />
                      Correct
                    </span>
                  )}
                  {hasAnswered && isSelected && !isCorrect && (
                    <span className="inline-flex items-center gap-1.5 text-xs text-danger shrink-0">
                      <XCircle className="w-4 h-4" />
                      Incorrect
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {selectedChoice !== null && (
            <div className="pt-4 border-t border-border-light space-y-4">
              {wrongQuip && (
                <p className="text-sm font-medium text-warning">{wrongQuip}</p>
              )}

              <p className="text-sm text-text-secondary leading-relaxed">
                {currentQuestion.presentation?.explanationStyled || currentQuestion.explanation}
              </p>

              {provenance && provenance.evidence.length > 0 && (
                <div className="text-xs text-text-muted space-y-1">
                  <div className="font-medium text-text-secondary">Supporting Evidence</div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1">
                    {provenance.evidence.map((ev, eIdx) =>
                      isSafeExternalUrl(ev.url) ? (
                        <a
                          key={eIdx}
                          href={ev.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-info hover:underline inline-flex items-center gap-1"
                        >
                          <span>
                            {ev.publisher}: {ev.title}
                          </span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      ) : (
                        <span key={eIdx}>
                          {ev.publisher}: {ev.title}
                        </span>
                      ),
                    )}
                  </div>
                </div>
              )}

              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={handleNext}
                  className="px-5 py-2.5 rounded-lg bg-accent-primary text-bg-primary text-sm font-semibold hover:opacity-90 inline-flex items-center gap-2"
                >
                  {index + 1 >= deck.length ? 'Finish Round' : 'Next Question'}
                  <ArrowRight className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </article>
      ) : null}
    </div>
  );
}
