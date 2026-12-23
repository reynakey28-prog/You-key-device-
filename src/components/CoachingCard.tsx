import { useState } from 'react';
import type { CallAnalysis, CoachingPoint } from '../types/call.ts';
import { formatTime, redactSensitiveText } from '../utils/privacy.ts';

interface CoachingCardProps {
  analysis: CallAnalysis;
  redactPii: boolean;
  onJumpToTimestamp: (sec: number) => void;
}

function CoachingItemRow({
  item,
  kind,
  redactPii,
  onJumpToTimestamp,
}: {
  item: CoachingPoint;
  kind: 'win' | 'opportunity';
  redactPii: boolean;
  onJumpToTimestamp: (sec: number) => void;
}) {
  const [copied, setCopied] = useState(false);
  const safeQuote = redactSensitiveText(item.quote, redactPii);
  const safeTitle = redactSensitiveText(item.title, redactPii);
  const safeExplanation = redactSensitiveText(item.explanation, redactPii);
  const safeAction = redactSensitiveText(item.action, redactPii);

  const handleCopyAction = async () => {
    try {
      await navigator.clipboard.writeText(safeAction);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable in restricted browser context
    }
  };

  return (
    <article className="py-5 first:pt-4 last:pb-2">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-slate-500 dark:text-slate-400">
            <span className="font-mono font-semibold text-slate-700 tabular-nums dark:text-slate-300">
              0{item.rank}
            </span>
            <span className="mx-1.5" aria-hidden="true">·</span>
            <span>{item.category}</span>
          </p>
          <h3 className="mt-1 text-base font-semibold text-slate-900 dark:text-slate-50">
            {safeTitle}
          </h3>
        </div>
        <button
          type="button"
          onClick={() => onJumpToTimestamp(item.timestampSec)}
          className="whitespace-nowrap shrink-0 rounded-md px-2 py-1 font-mono text-xs font-medium text-blue-700 tabular-nums transition-colors hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:text-blue-400 dark:hover:bg-blue-950/50"
        >
          <span className="mr-1" aria-hidden="true">▶️</span>
          {formatTime(item.timestampSec)}
        </button>
      </div>

      {safeQuote && (
        <blockquote className="mt-3 rounded-lg bg-slate-50 px-3.5 py-2.5 text-sm italic leading-relaxed text-slate-700 dark:bg-slate-950/70 dark:text-slate-300">
          &ldquo;{safeQuote}&rdquo;
        </blockquote>
      )}

      <p className="mt-3 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
        {safeExplanation}
      </p>

      <div className="mt-3 flex flex-wrap items-start justify-between gap-3 pt-1">
        <p className="text-sm leading-relaxed text-slate-800 dark:text-slate-200">
          <span
            className={`mr-1.5 font-semibold ${
              kind === 'win'
                ? 'text-emerald-700 dark:text-emerald-400'
                : 'text-amber-700 dark:text-amber-400'
            }`}
          >
            {kind === 'win' ? 'Keep doing:' : 'Try next time:'}
          </span>
          {safeAction}
        </p>

        {kind === 'opportunity' && (
          <button
            type="button"
            onClick={() => void handleCopyAction()}
            className="whitespace-nowrap shrink-0 text-xs font-semibold text-slate-500 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:text-slate-400 dark:hover:text-slate-100"
          >
            <span className="mr-1" aria-hidden="true">{copied ? '✅' : '📋'}</span>
            {copied ? 'Copied' : 'Copy prompt'}
          </button>
        )}
      </div>
    </article>
  );
}

export function CoachingCard({ analysis, redactPii, onJumpToTimestamp }: CoachingCardProps) {
  const hasTakeaways =
    analysis.discoveredPainPoints.length > 0 ||
    analysis.agreedNextSteps.length > 0 ||
    analysis.openRisks.length > 0;

  return (
    <section aria-label="Coaching card" className="space-y-6">
      {/* Side-by-side 3 Wins / 3 Opportunities Coaching Card */}
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-2">
        <div className="flex flex-col rounded-xl border border-slate-200 bg-white px-6 py-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3.5 dark:border-slate-800">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-50">
              <span className="mr-2" aria-hidden="true">🏆</span>3 Wins
            </h2>
            <span className="text-xs font-medium text-emerald-700 dark:text-emerald-400">
              Strengths observed
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {analysis.wins.map((win) => (
              <CoachingItemRow
                key={`win-${win.rank}`}
                item={win}
                kind="win"
                redactPii={redactPii}
                onJumpToTimestamp={onJumpToTimestamp}
              />
            ))}
          </div>
        </div>

        <div className="flex flex-col rounded-xl border border-slate-200 bg-white px-6 py-5 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 pb-3.5 dark:border-slate-800">
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-50">
              <span className="mr-2" aria-hidden="true">🎯</span>3 Opportunities
            </h2>
            <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
              Highest-leverage shifts
            </span>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
            {analysis.opportunities.map((opp) => (
              <CoachingItemRow
                key={`opp-${opp.rank}`}
                item={opp}
                kind="opportunity"
                redactPii={redactPii}
                onJumpToTimestamp={onJumpToTimestamp}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Discovery Takeaways strip */}
      {hasTakeaways && (
        <div className="grid grid-cols-1 gap-8 rounded-xl border border-slate-200 bg-white px-6 py-5 dark:border-slate-800 dark:bg-slate-900 md:grid-cols-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              <span className="mr-1.5" aria-hidden="true">🔥</span>Discovered pain points
            </h3>
            {analysis.discoveredPainPoints.length > 0 ? (
              <ul className="mt-3 space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                {analysis.discoveredPainPoints.map((pt, idx) => (
                  <li key={idx}>{redactSensitiveText(pt, redactPii)}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-slate-400 dark:text-slate-500">None explicitly captured.</p>
            )}
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              <span className="mr-1.5" aria-hidden="true">📅</span>Agreed next steps
            </h3>
            {analysis.agreedNextSteps.length > 0 ? (
              <ul className="mt-3 space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                {analysis.agreedNextSteps.map((step, idx) => (
                  <li key={idx}>{redactSensitiveText(step, redactPii)}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-slate-400 dark:text-slate-500">No firm next step agreed on call.</p>
            )}
          </div>

          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              <span className="mr-1.5" aria-hidden="true">⚠️</span>Open risks &amp; blockers
            </h3>
            {analysis.openRisks.length > 0 ? (
              <ul className="mt-3 space-y-2 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                {analysis.openRisks.map((risk, idx) => (
                  <li key={idx}>{redactSensitiveText(risk, redactPii)}</li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-sm text-slate-400 dark:text-slate-500">No major risks flagged.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
