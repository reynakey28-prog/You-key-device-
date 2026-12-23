import { useState } from 'react';
import type { CallAnalysis, MomentTag, TimelineBucket } from '../types/call.ts';
import { formatMomentEmoji, formatMomentTag, formatTime, redactSensitiveText } from '../utils/privacy.ts';

interface EngagementTimelineProps {
  analysis: CallAnalysis;
  currentTime: number;
  hasAudio: boolean;
  redactPii: boolean;
  onSeek: (sec: number) => void;
}

function barColorClass(tag: MomentTag, engagement: number): string {
  if (tag === 'objection') return 'bg-rose-500/85 hover:bg-rose-600 dark:bg-rose-500/80 dark:hover:bg-rose-400';
  if (tag === 'buying_signal') return 'bg-emerald-600/85 hover:bg-emerald-700 dark:bg-emerald-500/80 dark:hover:bg-emerald-400';
  if (tag === 'pain_point') return 'bg-amber-500/85 hover:bg-amber-600 dark:bg-amber-500/80 dark:hover:bg-amber-400';
  if (engagement >= 72) return 'bg-blue-600/90 hover:bg-blue-700 dark:bg-blue-500/90 dark:hover:bg-blue-400';
  if (engagement >= 45) return 'bg-blue-400/80 hover:bg-blue-500 dark:bg-blue-400/65 dark:hover:bg-blue-400';
  return 'bg-slate-300 hover:bg-slate-400 dark:bg-slate-700 dark:hover:bg-slate-600';
}

export function EngagementTimeline({
  analysis,
  currentTime,
  hasAudio,
  redactPii,
  onSeek,
}: EngagementTimelineProps) {
  const [hoveredBucket, setHoveredBucket] = useState<TimelineBucket | null>(null);
  const { metrics, timeline, transcript, speakers } = analysis;
  const safeDuration = Math.max(metrics.durationSec, 1);
  const progressPct = Math.max(0, Math.min(100, (currentTime / safeDuration) * 100));

  const activeBucket =
    hoveredBucket ??
    timeline.find((b) => currentTime >= b.startSec && currentTime < b.endSec) ??
    timeline[0] ??
    null;

  return (
    <section
      aria-label="Engagement timeline and call metrics"
      className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      {/* Flat KPI strip with hairline dividers (zero pill badges, zero nested cards) */}
      <div className="grid grid-cols-2 divide-x divide-y divide-slate-200 border-b border-slate-200 dark:divide-slate-800 dark:border-slate-800 sm:grid-cols-3 lg:grid-cols-5 lg:divide-y-0">
        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Call duration</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums dark:text-slate-50">
            {formatTime(metrics.durationSec)}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {metrics.totalTurns} turns · {metrics.speakerSwitchCount} switches
          </p>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Talk balance</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums dark:text-slate-50">
            {metrics.repTalkPercent}% / {metrics.prospectTalkPercent}%
          </p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            Rep vs. Prospect
          </p>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Questions asked</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums dark:text-slate-50">
            {metrics.questionCount}
          </p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {metrics.openQuestionCount} open-ended
          </p>
        </div>

        <div className="px-5 py-4">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Longest turn</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums dark:text-slate-50">
            {metrics.longestMonologueSec}s
          </p>
          <p className="mt-0.5 truncate text-xs text-slate-500 dark:text-slate-400">
            {redactSensitiveText(metrics.longestMonologueSpeaker, redactPii)}
          </p>
        </div>

        <div className="col-span-2 px-5 py-4 sm:col-span-1">
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">Avg. engagement</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums dark:text-slate-50">
            {metrics.avgEngagement} / 100
          </p>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {metrics.buyingSignalCount} signals · {metrics.objectionCount} objections
          </p>
        </div>
      </div>

      {/* Interactive engagement timeline chart (pure HTML/CSS bars) */}
      <div className="px-5 py-5 sm:px-6">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Engagement timeline
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Click any segment to jump straight to that moment in the transcript{hasAudio ? ' and audio player' : ''}.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600 dark:text-slate-400">
            <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-xs bg-blue-600 align-middle" />Momentum</span>
            <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-xs bg-emerald-600 align-middle" />Buying signal</span>
            <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-xs bg-amber-500 align-middle" />Pain point</span>
            <span><span className="mr-1 inline-block h-2.5 w-2.5 rounded-xs bg-rose-500 align-middle" />Objection</span>
          </div>
        </div>

        {/* Column chart container */}
        <div className="relative pt-2">
          <div className="flex h-36 items-end gap-1 border-b border-slate-200 pb-0.5 dark:border-slate-700 sm:gap-1.5">
            {timeline.map((bucket) => {
              const isCurrent = currentTime >= bucket.startSec && currentTime < bucket.endSec;
              const barHeightPct = Math.max(12, Math.min(100, bucket.engagement));
              const emoji = formatMomentEmoji(bucket.dominantTag);

              return (
                <button
                  key={bucket.index}
                  type="button"
                  onMouseEnter={() => setHoveredBucket(bucket)}
                  onFocus={() => setHoveredBucket(bucket)}
                  onMouseLeave={() => setHoveredBucket(null)}
                  onClick={() => onSeek(bucket.startSec)}
                  aria-label={`${formatTime(bucket.startSec)} to ${formatTime(bucket.endSec)}, engagement ${bucket.engagement}, ${formatMomentTag(bucket.dominantTag)}`}
                  className="group relative flex h-full flex-1 flex-col items-center justify-end focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  {emoji && bucket.dominantTag !== 'none' && bucket.dominantTag !== 'question' && (
                    <span className="mb-1 text-[11px] leading-none" aria-hidden="true">
                      {emoji}
                    </span>
                  )}
                  <span
                    className={`w-full rounded-t-sm transition-opacity calllens-ease ${barColorClass(
                      bucket.dominantTag,
                      bucket.engagement
                    )} ${isCurrent ? 'ring-2 ring-slate-900 dark:ring-white' : ''}`}
                    style={{ height: `${barHeightPct}%` }}
                  />
                </button>
              );
            })}
          </div>

          {/* Live playback head across bars */}
          {hasAudio && currentTime > 0 && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 w-0.5 bg-slate-900 dark:bg-white"
              style={{ left: `${progressPct}%` }}
            />
          )}

          {/* Start / midpoint / end time labels */}
          <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
            <span>00:00</span>
            <span>{formatTime(safeDuration / 2)}</span>
            <span>{formatTime(safeDuration)}</span>
          </div>
        </div>

        {/* Synchronized speaker swimlane */}
        <div className="mt-5">
          <div className="mb-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="font-medium text-slate-700 dark:text-slate-300">Speaker cadence</span>
            <div className="flex flex-wrap items-center gap-3">
              {speakers.slice(0, 4).map((sp) => {
                const isRep = sp.role === 'rep' || sp.role === 'host';
                return (
                  <span key={sp.id} className="inline-flex items-center gap-1.5">
                    <span
                      className={`inline-block h-2.5 w-2.5 rounded-xs ${
                        isRep ? 'bg-blue-600 dark:bg-blue-500' : 'bg-teal-600 dark:bg-teal-500'
                      }`}
                    />
                    <span className="max-w-[140px] truncate">{redactSensitiveText(sp.label, redactPii)}</span>
                    <span className="font-mono tabular-nums">{sp.talkPercent}%</span>
                  </span>
                );
              })}
            </div>
          </div>

          <div className="relative flex h-6 w-full overflow-hidden rounded-md bg-slate-100 dark:bg-slate-800">
            {transcript.map((seg) => {
              const widthPct = Math.max(0.4, ((Math.max(0.5, seg.endSec - seg.startSec)) / safeDuration) * 100);
              const isRep = seg.role === 'rep' || seg.role === 'host';
              return (
                <button
                  key={seg.id}
                  type="button"
                  onClick={() => onSeek(seg.startSec)}
                  title={`${seg.speakerLabel} (${formatTime(seg.startSec)})`}
                  aria-label={`Jump to ${seg.speakerLabel} at ${formatTime(seg.startSec)}`}
                  style={{ width: `${widthPct}%` }}
                  className={`h-full border-r border-white/50 transition-opacity hover:opacity-80 dark:border-slate-950/60 ${
                    isRep ? 'bg-blue-600 dark:bg-blue-500' : 'bg-teal-600 dark:bg-teal-500'
                  }`}
                />
              );
            })}
            {hasAudio && currentTime > 0 && (
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-white shadow-sm"
                style={{ left: `${progressPct}%` }}
              />
            )}
          </div>
        </div>

        {/* Focused bucket detail bar */}
        {activeBucket && (
          <div className="mt-4 flex flex-col gap-1 border-t border-slate-100 pt-3 text-xs dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-center gap-2 text-slate-700 dark:text-slate-300">
              <span className="shrink-0 font-mono font-semibold text-slate-900 tabular-nums dark:text-slate-100">
                {formatTime(activeBucket.startSec)}–{formatTime(activeBucket.endSec)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="shrink-0 font-medium">
                {formatMomentEmoji(activeBucket.dominantTag) ? `${formatMomentEmoji(activeBucket.dominantTag)} ` : ''}
                {formatMomentTag(activeBucket.dominantTag)}
              </span>
              <span aria-hidden="true">·</span>
              <span className="truncate text-slate-500 dark:text-slate-400">
                {redactSensitiveText(activeBucket.highlightNote, redactPii)}
              </span>
            </div>
            <span className="shrink-0 font-mono text-slate-500 tabular-nums dark:text-slate-400">
              Engagement {activeBucket.engagement}/100 · Rep {activeBucket.repShare}%
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
