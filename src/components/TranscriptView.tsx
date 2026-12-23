import { useEffect, useMemo, useRef, useState } from 'react';
import type { CallAnalysis, MomentTag, SpeakerRole } from '../types/call.ts';
import { formatMomentEmoji, formatMomentTag, formatTime, redactSensitiveText } from '../utils/privacy.ts';

interface TranscriptViewProps {
  analysis: CallAnalysis;
  currentTime: number;
  hasAudio: boolean;
  redactPii: boolean;
  highlightedSegmentId: string | null;
  onSeek: (sec: number, segmentId: string) => void;
  onRenameSpeaker: (speakerId: string, newLabel: string, newRole: SpeakerRole) => void;
}

const MOMENT_FILTERS: Array<{ id: 'all' | 'questions' | MomentTag; label: string }> = [
  { id: 'all', label: 'All turns' },
  { id: 'questions', label: 'Questions' },
  { id: 'objection', label: 'Objections' },
  { id: 'buying_signal', label: 'Buying signals' },
  { id: 'pain_point', label: 'Pain points' },
  { id: 'next_step', label: 'Next steps' },
  { id: 'monologue', label: 'Long turns' },
];

export function TranscriptView({
  analysis,
  currentTime,
  hasAudio,
  redactPii,
  highlightedSegmentId,
  onSeek,
  onRenameSpeaker,
}: TranscriptViewProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState<string>('all');
  const [momentFilter, setMomentFilter] = useState<'all' | 'questions' | MomentTag>('all');
  const [showRenamePanel, setShowRenamePanel] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const segmentRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const activeSegmentId = useMemo(() => {
    if (!hasAudio) return highlightedSegmentId;
    const playingMatch = analysis.transcript.find(
      (s) => currentTime >= s.startSec && currentTime < Math.max(s.endSec, s.startSec + 0.5)
    );
    return playingMatch?.id ?? highlightedSegmentId;
  }, [analysis.transcript, currentTime, hasAudio, highlightedSegmentId]);

  useEffect(() => {
    if (!highlightedSegmentId) return;
    const el = segmentRefs.current.get(highlightedSegmentId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightedSegmentId]);

  const filteredSegments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return analysis.transcript.filter((seg) => {
      if (speakerFilter !== 'all' && seg.speakerId !== speakerFilter) return false;
      if (momentFilter === 'questions') {
        if (seg.momentTag !== 'question' && seg.momentTag !== 'open_question' && !seg.text.includes('?')) {
          return false;
        }
      } else if (momentFilter !== 'all' && seg.momentTag !== momentFilter) {
        return false;
      }
      if (q) {
        const displayText = redactSensitiveText(seg.text, redactPii).toLowerCase();
        const displaySpeaker = redactSensitiveText(seg.speakerLabel, redactPii).toLowerCase();
        if (!displayText.includes(q) && !displaySpeaker.includes(q)) return false;
      }
      return true;
    });
  }, [analysis.transcript, speakerFilter, momentFilter, searchQuery, redactPii]);

  const handleCopyTurn = async (id: string, text: string, speaker: string, startSec: number) => {
    try {
      await navigator.clipboard.writeText(`[${formatTime(startSec)}] ${speaker}: ${text}`);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <section
      aria-label="Speaker-labeled transcript"
      className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
    >
      {/* Header + Controls */}
      <div className="space-y-4 border-b border-slate-200 px-5 py-4 dark:border-slate-800 sm:px-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Speaker-labeled transcript
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Showing {filteredSegments.length} of {analysis.transcript.length} turns
              {!analysis.hasTimestampsFromAudio && ' · Timestamps estimated from call length'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowRenamePanel((v) => !v)}
            className="whitespace-nowrap rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <span className="mr-1.5" aria-hidden="true">✏️</span>
            {showRenamePanel ? 'Done editing speakers' : 'Edit speakers'}
          </button>
        </div>

        {/* Inline speaker rename editor */}
        {showRenamePanel && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-950/60">
            <p className="mb-3 text-xs font-medium text-slate-600 dark:text-slate-400">
              Rename speakers or adjust their role to recalculate talk balance live.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {analysis.speakers.map((sp) => (
                <div key={sp.id} className="flex items-center gap-2">
                  <input
                    type="text"
                    maxLength={60}
                    value={sp.label}
                    aria-label={`Rename ${sp.label}`}
                    onChange={(e) => onRenameSpeaker(sp.id, e.target.value, sp.role)}
                    className="h-9 min-w-0 flex-1 rounded-md border border-slate-300 bg-white px-2.5 text-sm text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                  <select
                    value={sp.role}
                    aria-label={`Role for ${sp.label}`}
                    onChange={(e) => onRenameSpeaker(sp.id, sp.label, e.target.value as SpeakerRole)}
                    className="h-9 shrink-0 rounded-md border border-slate-300 bg-white px-2 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <option value="rep">Rep</option>
                    <option value="host">Host</option>
                    <option value="prospect">Prospect</option>
                    <option value="participant">Participant</option>
                  </select>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Search + Speaker filter row */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <span
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs"
              aria-hidden="true"
            >
              🔍
            </span>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search transcript..."
              aria-label="Search transcript"
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
            />
          </div>

          <select
            value={speakerFilter}
            aria-label="Filter by speaker"
            onChange={(e) => setSpeakerFilter(e.target.value)}
            className="h-9 shrink-0 rounded-lg border border-slate-200 bg-slate-50 px-3 text-xs font-medium text-slate-800 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
          >
            <option value="all">All speakers</option>
            {analysis.speakers.map((sp) => (
              <option key={sp.id} value={sp.id}>
                {redactSensitiveText(sp.label, redactPii)} ({sp.talkPercent}%)
              </option>
            ))}
          </select>
        </div>

        {/* Interactive moment filter tabs */}
        <div className="flex flex-wrap items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800">
          {MOMENT_FILTERS.map((tab) => {
            const active = momentFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMomentFilter(tab.id)}
                className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors calllens-ease focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                  active
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-950 dark:text-slate-50'
                    : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Transcript rows */}
      <div className="transcript-scroll max-h-[600px] divide-y divide-slate-100 overflow-y-auto dark:divide-slate-800/80">
        {filteredSegments.length === 0 ? (
          <div className="px-6 py-12 text-center">
            <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
              No transcript turns match your current filters.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearchQuery('');
                setSpeakerFilter('all');
                setMomentFilter('all');
              }}
              className="mt-3 text-xs font-semibold text-blue-700 hover:underline dark:text-blue-400"
            >
              Reset filters
            </button>
          </div>
        ) : (
          filteredSegments.map((seg) => {
            const isRep = seg.role === 'rep' || seg.role === 'host';
            const isActive = seg.id === activeSegmentId;
            const displayText = redactSensitiveText(seg.text, redactPii);
            const displaySpeaker = redactSensitiveText(seg.speakerLabel, redactPii);
            const momentEmoji = formatMomentEmoji(seg.momentTag);

            return (
              <div
                key={seg.id}
                ref={(el) => {
                  if (el) segmentRefs.current.set(seg.id, el);
                  else segmentRefs.current.delete(seg.id);
                }}
                className={`px-5 py-4 transition-colors sm:px-6 ${
                  isActive
                    ? 'bg-blue-50/70 dark:bg-blue-950/35'
                    : 'hover:bg-slate-50/80 dark:hover:bg-slate-800/40'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => onSeek(seg.startSec, seg.id)}
                      className="font-mono font-semibold text-blue-700 tabular-nums hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:text-blue-400"
                    >
                      {formatTime(seg.startSec)}
                    </button>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                    <span
                      className={`font-semibold ${
                        isRep
                          ? 'text-blue-800 dark:text-blue-300'
                          : 'text-teal-800 dark:text-teal-300'
                      }`}
                    >
                      {displaySpeaker}
                    </span>
                    {seg.momentTag !== 'none' && (
                      <>
                        <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                        <span className="text-slate-600 dark:text-slate-400">
                          {momentEmoji ? `${momentEmoji} ` : ''}
                          {formatMomentTag(seg.momentTag)}
                        </span>
                      </>
                    )}
                  </div>

                  <div className="flex items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
                    <span className="hidden font-mono tabular-nums sm:inline">
                      Eng {seg.engagement}
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyTurn(seg.id, displayText, displaySpeaker, seg.startSec)}
                      aria-label="Copy transcript turn"
                      className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100"
                    >
                      <span aria-hidden="true">{copiedId === seg.id ? '✅' : '📋'}</span>
                    </button>
                  </div>
                </div>

                <p className="mt-2 max-w-[75ch] text-sm leading-relaxed text-slate-800 dark:text-slate-200">
                  {displayText}
                </p>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
}
