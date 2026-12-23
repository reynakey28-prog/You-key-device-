import { useEffect, useMemo, useRef, useState } from 'react';
import type { AnalyzeOptions, CallAnalysis, SpeakerRole } from './types/call.ts';
import {
  buildCoachingMarkdown,
  buildTranscriptCsv,
  countSensitiveMatches,
  formatCallType,
  formatTime,
  redactSensitiveText,
  sanitizeFilenameSegment,
  triggerSafeDownload,
} from './utils/privacy.ts';
import { UploadWorkspace } from './components/UploadWorkspace.tsx';
import { EngagementTimeline } from './components/EngagementTimeline.tsx';
import { CoachingCard } from './components/CoachingCard.tsx';
import { TranscriptView } from './components/TranscriptView.tsx';
import { AudioPlayerBar } from './components/AudioPlayerBar.tsx';

const HISTORY_STORAGE_KEY = 'calllens_local_history_v1';
const SAVE_OPT_IN_KEY = 'calllens_save_history_opt_in';
const THEME_STORAGE_KEY = 'calllens_theme_v1';
const MAX_LOCAL_HISTORY = 10;

function readInitialTheme(): 'light' | 'dark' {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // Storage unavailable
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function readInitialHistoryOptIn(): boolean {
  try {
    return localStorage.getItem(SAVE_OPT_IN_KEY) === 'true';
  } catch {
    return false;
  }
}

function readLocalHistory(): CallAnalysis[] {
  try {
    const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_LOCAL_HISTORY);
  } catch {
    return [];
  }
}

function recalculateSpeakerStats(analysis: CallAnalysis, speakerId: string, newLabel: string, newRole: SpeakerRole): CallAnalysis {
  const safeLabel = newLabel.slice(0, 60) || 'Speaker';
  const updatedTranscript = analysis.transcript.map((seg) =>
    seg.speakerId === speakerId ? { ...seg, speakerLabel: safeLabel, role: newRole } : seg
  );

  const map = new Map<
    string,
    {
      id: string;
      label: string;
      role: SpeakerRole;
      talkTimeSec: number;
      wordCount: number;
      turnCount: number;
      questionCount: number;
    }
  >();

  let totalTalk = 0;
  let longestMonologueSec = 0;
  let longestMonologueSpeaker = updatedTranscript[0]?.speakerLabel ?? 'Speaker';
  let questionCount = 0;
  let openQuestionCount = 0;

  for (const seg of updatedTranscript) {
    const dur = Math.max(1, seg.endSec - seg.startSec);
    const words = seg.text.trim() ? seg.text.trim().split(/\s+/).length : 0;
    totalTalk += dur;
    if (dur > longestMonologueSec) {
      longestMonologueSec = dur;
      longestMonologueSpeaker = seg.speakerLabel;
    }
    const isQ = seg.momentTag === 'question' || seg.momentTag === 'open_question' || seg.text.includes('?');
    if (isQ && (seg.role === 'rep' || seg.role === 'host')) {
      questionCount += 1;
      if (seg.momentTag === 'open_question') openQuestionCount += 1;
    }

    const existing = map.get(seg.speakerId);
    if (existing) {
      existing.talkTimeSec += dur;
      existing.wordCount += words;
      existing.turnCount += 1;
      if (isQ) existing.questionCount += 1;
    } else {
      map.set(seg.speakerId, {
        id: seg.speakerId,
        label: seg.speakerLabel,
        role: seg.role,
        talkTimeSec: dur,
        wordCount: words,
        turnCount: 1,
        questionCount: isQ ? 1 : 0,
      });
    }
  }

  const speakers = Array.from(map.values())
    .sort((a, b) => b.talkTimeSec - a.talkTimeSec)
    .map((sp) => ({
      ...sp,
      talkTimeSec: Math.round(sp.talkTimeSec),
      talkPercent: Math.round((sp.talkTimeSec / Math.max(1, totalTalk)) * 100),
    }));

  const repTalk = speakers
    .filter((s) => s.role === 'rep' || s.role === 'host')
    .reduce((acc, s) => acc + s.talkTimeSec, 0);
  const prospectTalk = speakers
    .filter((s) => s.role === 'prospect' || s.role === 'participant')
    .reduce((acc, s) => acc + s.talkTimeSec, 0);
  const repTalkPercent = Math.round((repTalk / Math.max(1, repTalk + prospectTalk)) * 100);
  const prospectTalkPercent = Math.max(0, 100 - repTalkPercent);

  const timeline = analysis.timeline.map((bucket) => {
    const overlapping = updatedTranscript.filter((seg) => seg.endSec >= bucket.startSec && seg.startSec <= bucket.endSec);
    if (overlapping.length === 0) return bucket;
    let repDur = 0;
    let prospectDur = 0;
    for (const seg of overlapping) {
      const overlap = Math.max(0.2, Math.min(bucket.endSec, seg.endSec) - Math.max(bucket.startSec, seg.startSec));
      if (seg.role === 'rep' || seg.role === 'host') repDur += overlap;
      else prospectDur += overlap;
    }
    const totalOverlap = Math.max(0.2, repDur + prospectDur);
    return {
      ...bucket,
      repShare: Math.round((repDur / totalOverlap) * 100),
      prospectShare: Math.round((prospectDur / totalOverlap) * 100),
    };
  });

  return {
    ...analysis,
    speakers,
    transcript: updatedTranscript,
    timeline,
    metrics: {
      ...analysis.metrics,
      repTalkPercent,
      prospectTalkPercent,
      questionCount,
      openQuestionCount,
      longestMonologueSec: Math.round(longestMonologueSec),
      longestMonologueSpeaker,
    },
  };
}

export default function App() {
  const [theme, setTheme] = useState<'light' | 'dark'>(readInitialTheme);
  const [analysis, setAnalysis] = useState<CallAnalysis | null>(null);
  const [audioObjectUrl, setAudioObjectUrl] = useState<string | null>(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [highlightedSegmentId, setHighlightedSegmentId] = useState<string | null>(null);

  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analyzeStage, setAnalyzeStage] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [redactPii, setRedactPii] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [saveHistoryLocally, setSaveHistoryLocally] = useState<boolean>(readInitialHistoryOptIn);
  const [history, setHistory] = useState<CallAnalysis[]>(() =>
    readInitialHistoryOptIn() ? readLocalHistory() : []
  );

  const audioRef = useRef<HTMLAudioElement>(null);
  const stageTimerRef = useRef<number | null>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  // Sync Tailwind v4 dark class on root HTML element
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Storage unavailable
    }
  }, [theme]);

  // Revoke object URL whenever replaced or unmounted so audio bytes never linger in memory
  useEffect(() => {
    return () => {
      if (audioObjectUrl) {
        URL.revokeObjectURL(audioObjectUrl);
      }
    };
  }, [audioObjectUrl]);

  // Close export menu on outside click or Escape
  useEffect(() => {
    if (!exportOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setExportOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setExportOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [exportOpen]);

  const clearStageTimer = () => {
    if (stageTimerRef.current !== null) {
      window.clearInterval(stageTimerRef.current);
      stageTimerRef.current = null;
    }
  };

  useEffect(() => () => clearStageTimer(), []);

  const persistHistory = (nextList: CallAnalysis[], optIn: boolean) => {
    try {
      if (optIn) {
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(nextList.slice(0, MAX_LOCAL_HISTORY)));
      } else {
        localStorage.removeItem(HISTORY_STORAGE_KEY);
      }
    } catch {
      // Storage full or restricted
    }
  };

  const handleToggleSaveHistory = (nextOptIn: boolean) => {
    setSaveHistoryLocally(nextOptIn);
    try {
      localStorage.setItem(SAVE_OPT_IN_KEY, nextOptIn ? 'true' : 'false');
    } catch {
      // Storage unavailable
    }
    if (!nextOptIn) {
      setHistory([]);
      persistHistory([], false);
    } else if (analysis) {
      const updated = [analysis, ...history.filter((h) => h.id !== analysis.id)].slice(0, MAX_LOCAL_HISTORY);
      setHistory(updated);
      persistHistory(updated, true);
    }
  };

  const releaseAudio = () => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.currentTime = 0;
    }
    setAudioObjectUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return null;
    });
    setAudioDuration(0);
    setCurrentTime(0);
    setIsPlaying(false);
  };

  const handleAnalyzeAudio = async (file: File, durationSec: number, options: AnalyzeOptions) => {
    setIsAnalyzing(true);
    setErrorMessage(null);
    setAnalyzeStage('Transcribing recording with speaker turns...');

    const stages = [
      'Transcribing recording with speaker turns...',
      'Labeling speakers and alignment timestamps...',
      'Building engagement timeline and talk balance...',
      'Drafting your 3 wins & 3 opportunities coaching card...',
    ];
    let stageIdx = 0;
    clearStageTimer();
    stageTimerRef.current = window.setInterval(() => {
      stageIdx = Math.min(stages.length - 1, stageIdx + 1);
      setAnalyzeStage(stages[stageIdx]);
    }, 3500);

    try {
      const formData = new FormData();
      formData.append('audio', file);
      formData.append('durationSec', String(Math.round(durationSec || 0)));
      formData.append('options', JSON.stringify(options));

      const response = await fetch('/api/analyze-audio', {
        method: 'POST',
        body: formData,
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof payload?.error === 'string' ? payload.error : 'Unable to analyze audio recording.');
      }

      const result = payload as CallAnalysis;
      releaseAudio();
      const nextUrl = URL.createObjectURL(file);
      setAudioObjectUrl(nextUrl);
      setAudioDuration(durationSec > 0 ? durationSec : result.metrics.durationSec);
      setAnalysis(result);
      setHighlightedSegmentId(null);

      if (saveHistoryLocally) {
        const nextHistory = [result, ...history.filter((h) => h.id !== result.id)].slice(0, MAX_LOCAL_HISTORY);
        setHistory(nextHistory);
        persistHistory(nextHistory, true);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Something went wrong while analyzing this call.');
    } finally {
      clearStageTimer();
      setIsAnalyzing(false);
      setAnalyzeStage('');
    }
  };

  const handleAnalyzeTranscript = async (text: string, sourceName: string, options: AnalyzeOptions) => {
    setIsAnalyzing(true);
    setErrorMessage(null);
    setAnalyzeStage('Analyzing transcript structure and speaker roles...');

    try {
      const response = await fetch('/api/analyze-transcript', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript: text,
          sourceName,
          options,
        }),
      });

      const payload = await response.json().catch(() => ({}));
      if (!response.ok) {
        throw new Error(typeof payload?.error === 'string' ? payload.error : 'Unable to analyze transcript.');
      }

      const result = payload as CallAnalysis;
      releaseAudio();
      setAnalysis(result);
      setHighlightedSegmentId(null);

      if (saveHistoryLocally) {
        const nextHistory = [result, ...history.filter((h) => h.id !== result.id)].slice(0, MAX_LOCAL_HISTORY);
        setHistory(nextHistory);
        persistHistory(nextHistory, true);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Something went wrong while analyzing this transcript.');
    } finally {
      setIsAnalyzing(false);
      setAnalyzeStage('');
    }
  };

  const handleSeek = (sec: number, segmentId?: string) => {
    const clamped = Math.max(0, Math.min(sec, audioDuration || analysis?.metrics.durationSec || sec));
    setCurrentTime(clamped);

    if (segmentId) {
      setHighlightedSegmentId(segmentId);
    } else if (analysis) {
      const matched = analysis.transcript.find((s) => clamped >= s.startSec && clamped <= s.endSec + 0.5);
      if (matched) setHighlightedSegmentId(matched.id);
    }

    if (audioRef.current && audioObjectUrl) {
      audioRef.current.currentTime = clamped;
      audioRef.current.play().catch(() => {});
    }
  };

  const handleTogglePlay = () => {
    const audio = audioRef.current;
    if (!audio || !audioObjectUrl) return;
    if (audio.paused) {
      audio.play().catch(() => {});
    } else {
      audio.pause();
    }
  };

  const handleSkip = (deltaSec: number) => {
    const audio = audioRef.current;
    if (!audio || !audioObjectUrl) return;
    const target = Math.max(0, Math.min(audio.duration || audioDuration, audio.currentTime + deltaSec));
    audio.currentTime = target;
    setCurrentTime(target);
  };

  const handleRateChange = (rate: number) => {
    setPlaybackRate(rate);
    if (audioRef.current) audioRef.current.playbackRate = rate;
  };

  const handleToggleMute = () => {
    setIsMuted((prev) => {
      const next = !prev;
      if (audioRef.current) audioRef.current.muted = next;
      return next;
    });
  };

  const handleRenameSpeaker = (speakerId: string, newLabel: string, newRole: SpeakerRole) => {
    setAnalysis((prev) => {
      if (!prev) return prev;
      const updated = recalculateSpeakerStats(prev, speakerId, newLabel, newRole);
      if (saveHistoryLocally) {
        const nextHistory = [updated, ...history.filter((h) => h.id !== updated.id)].slice(0, MAX_LOCAL_HISTORY);
        setHistory(nextHistory);
        persistHistory(nextHistory, true);
      }
      return updated;
    });
  };

  const handleResetToNewCall = () => {
    releaseAudio();
    setAnalysis(null);
    setHighlightedSegmentId(null);
    setErrorMessage(null);
    setExportOpen(false);
    setRedactPii(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePurgeAllData = () => {
    releaseAudio();
    setAnalysis(null);
    setHistory([]);
    persistHistory([], false);
    setHighlightedSegmentId(null);
    setErrorMessage(null);
    setExportOpen(false);
    setRedactPii(false);
  };

  const handleLoadHistoryItem = (item: CallAnalysis) => {
    releaseAudio();
    setAnalysis(item);
    setHighlightedSegmentId(null);
    setErrorMessage(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleDeleteHistoryItem = (id: string) => {
    const next = history.filter((item) => item.id !== id);
    setHistory(next);
    persistHistory(next, saveHistoryLocally);
  };

  const sensitiveCount = useMemo(() => (analysis ? countSensitiveMatches(analysis) : 0), [analysis]);

  const handleExportMarkdown = () => {
    if (!analysis) return;
    const base = sanitizeFilenameSegment(analysis.callTitle);
    triggerSafeDownload(buildCoachingMarkdown(analysis, redactPii), `${base}-coaching.md`, 'text/markdown;charset=utf-8');
    setExportOpen(false);
  };

  const handleExportCsv = () => {
    if (!analysis) return;
    const base = sanitizeFilenameSegment(analysis.callTitle);
    triggerSafeDownload(buildTranscriptCsv(analysis, redactPii), `${base}-transcript.csv`, 'text/csv;charset=utf-8');
    setExportOpen(false);
  };

  const handleExportJson = () => {
    if (!analysis) return;
    const base = sanitizeFilenameSegment(analysis.callTitle);
    const exportPayload = redactPii
      ? {
          ...analysis,
          callTitle: redactSensitiveText(analysis.callTitle, true),
          executiveSummary: redactSensitiveText(analysis.executiveSummary, true),
          discoveredPainPoints: analysis.discoveredPainPoints.map((p) => redactSensitiveText(p, true)),
          agreedNextSteps: analysis.agreedNextSteps.map((n) => redactSensitiveText(n, true)),
          openRisks: analysis.openRisks.map((r) => redactSensitiveText(r, true)),
          transcript: analysis.transcript.map((s) => ({
            ...s,
            speakerLabel: redactSensitiveText(s.speakerLabel, true),
            text: redactSensitiveText(s.text, true),
          })),
          wins: analysis.wins.map((w) => ({
            ...w,
            title: redactSensitiveText(w.title, true),
            quote: redactSensitiveText(w.quote, true),
            explanation: redactSensitiveText(w.explanation, true),
            action: redactSensitiveText(w.action, true),
          })),
          opportunities: analysis.opportunities.map((o) => ({
            ...o,
            title: redactSensitiveText(o.title, true),
            quote: redactSensitiveText(o.quote, true),
            explanation: redactSensitiveText(o.explanation, true),
            action: redactSensitiveText(o.action, true),
          })),
        }
      : analysis;
    triggerSafeDownload(JSON.stringify(exportPayload, null, 2), `${base}.json`, 'application/json;charset=utf-8');
    setExportOpen(false);
  };

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      {/* Hidden native HTML5 audio element synced to AudioPlayerBar */}
      {audioObjectUrl && (
        <audio
          ref={audioRef}
          src={audioObjectUrl}
          preload="metadata"
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration;
            if (Number.isFinite(dur) && dur > 0) setAudioDuration(dur);
          }}
          onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => setIsPlaying(false)}
        />
      )}

      {/* Clean 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/95 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-950/95">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-8 px-4 sm:px-6">
          {/* Zone 1: Single-line brand wordmark */}
          <button
            type="button"
            onClick={handleResetToNewCall}
            className="whitespace-nowrap shrink-0 font-display text-lg font-bold tracking-tight text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:text-slate-50"
          >
            <span className="mr-1.5" aria-hidden="true">🎧</span>CallLens
          </button>

          {/* Zone 2: Concise single-line navigation links */}
          <nav className="hidden items-center gap-6 text-sm font-medium text-slate-600 dark:text-slate-400 md:flex">
            {analysis ? (
              <>
                <a href="#timeline" className="whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-slate-100">
                  Timeline
                </a>
                <a href="#coaching" className="whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-slate-100">
                  Coaching
                </a>
                <a href="#transcript" className="whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-slate-100">
                  Transcript
                </a>
                <a href="#privacy-footer" className="whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-slate-100">
                  Privacy
                </a>
              </>
            ) : (
              <>
                <span className="whitespace-nowrap shrink-0 text-slate-500 dark:text-slate-400">
                  Transcript
                </span>
                <span className="whitespace-nowrap shrink-0 text-slate-500 dark:text-slate-400">
                  Timeline
                </span>
                <span className="whitespace-nowrap shrink-0 text-slate-500 dark:text-slate-400">
                  Coaching Card
                </span>
                <a href="#privacy-footer" className="whitespace-nowrap shrink-0 transition-colors hover:text-slate-900 dark:hover:text-slate-100">
                  Privacy
                </a>
              </>
            )}
          </nav>

          {/* Zone 3: Single primary action */}
          <div className="shrink-0">
            {analysis ? (
              <button
                type="button"
                onClick={handleResetToNewCall}
                className="whitespace-nowrap shrink-0 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
              >
                New Call
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
                className="whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <span className="mr-1.5" aria-hidden="true">{theme === 'dark' ? '☀️' : '🌙'}</span>
                {theme === 'dark' ? 'Light' : 'Dark'}
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className={`flex-1 ${audioObjectUrl && analysis ? 'pb-24' : 'pb-12'}`}>
        {!analysis ? (
          <UploadWorkspace
            isAnalyzing={isAnalyzing}
            analyzeStage={analyzeStage}
            errorMessage={errorMessage}
            onDismissError={() => setErrorMessage(null)}
            onAnalyzeAudio={(file, dur, opts) => void handleAnalyzeAudio(file, dur, opts)}
            onAnalyzeTranscript={(text, name, opts) => void handleAnalyzeTranscript(text, name, opts)}
            saveHistoryLocally={saveHistoryLocally}
            onToggleSaveHistory={handleToggleSaveHistory}
            history={history}
            onLoadHistoryItem={handleLoadHistoryItem}
            onDeleteHistoryItem={handleDeleteHistoryItem}
            onClearAllHistory={() => {
              setHistory([]);
              persistHistory([], false);
            }}
          />
        ) : (
          <div className="mx-auto w-full max-w-7xl space-y-6 px-4 py-8 sm:px-6">
            {/* Report Header + Workspace Toolbar */}
            <div className="flex flex-col gap-5 border-b border-slate-200 pb-6 dark:border-slate-800 lg:flex-row lg:items-start lg:justify-between">
              <div className="max-w-3xl">
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  <span>{formatCallType(analysis.callType)}</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{formatTime(analysis.metrics.durationSec)}</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span className="truncate">{analysis.sourceName}</span>
                </p>
                <h1 className="mt-1.5 text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-3xl">
                  {redactSensitiveText(analysis.callTitle, redactPii)}
                </h1>
                <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
                  {redactSensitiveText(analysis.executiveSummary, redactPii)}
                </p>
              </div>

              {/* Workspace controls (kept out of header!) */}
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setRedactPii((prev) => !prev)}
                  aria-pressed={redactPii}
                  className={`whitespace-nowrap shrink-0 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 ${
                    redactPii
                      ? 'border-blue-600 bg-blue-50 text-blue-800 dark:border-blue-500 dark:bg-blue-950/60 dark:text-blue-200'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="mr-1.5" aria-hidden="true">🔒</span>
                  {redactPii
                    ? `Sensitive Info Masked${sensitiveCount > 0 ? ` (${sensitiveCount})` : ''}`
                    : `Mask Sensitive Info${sensitiveCount > 0 ? ` (${sensitiveCount})` : ''}`}
                </button>

                <div ref={exportMenuRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setExportOpen((prev) => !prev)}
                    aria-expanded={exportOpen}
                    className="whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    <span className="mr-1.5" aria-hidden="true">📥</span>Export
                  </button>
                  {exportOpen && (
                    <div className="absolute right-0 z-20 mt-2 w-52 overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-lg dark:border-slate-700 dark:bg-slate-900">
                      <button
                        type="button"
                        onClick={handleExportMarkdown}
                        className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <span aria-hidden="true">📝</span>Coaching report (.md)
                      </button>
                      <button
                        type="button"
                        onClick={handleExportCsv}
                        className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <span aria-hidden="true">📊</span>Transcript (.csv)
                      </button>
                      <button
                        type="button"
                        onClick={handleExportJson}
                        className="flex w-full items-center gap-2 px-4 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <span aria-hidden="true">📦</span>Full analysis (.json)
                      </button>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                  aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}
                  className="whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <span aria-hidden="true">{theme === 'dark' ? '☀️' : '🌙'}</span>
                </button>

                <button
                  type="button"
                  onClick={handlePurgeAllData}
                  className="whitespace-nowrap shrink-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-rose-600 transition-colors hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 dark:border-slate-700 dark:bg-slate-900 dark:text-rose-400 dark:hover:bg-rose-950/40"
                >
                  <span className="mr-1" aria-hidden="true">🗑️</span>Clear
                </button>
              </div>
            </div>

            <div id="timeline" className="scroll-mt-20">
              <EngagementTimeline
                analysis={analysis}
                currentTime={currentTime}
                hasAudio={Boolean(audioObjectUrl)}
                redactPii={redactPii}
                onSeek={(sec) => handleSeek(sec)}
              />
            </div>

            <div id="coaching" className="scroll-mt-20">
              <CoachingCard
                analysis={analysis}
                redactPii={redactPii}
                onJumpToTimestamp={(sec) => handleSeek(sec)}
              />
            </div>

            <div id="transcript" className="scroll-mt-20">
              <TranscriptView
                analysis={analysis}
                currentTime={currentTime}
                hasAudio={Boolean(audioObjectUrl)}
                redactPii={redactPii}
                highlightedSegmentId={highlightedSegmentId}
                onSeek={(sec, segId) => handleSeek(sec, segId)}
                onRenameSpeaker={handleRenameSpeaker}
              />
            </div>
          </div>
        )}
      </main>

      {/* Quiet privacy-first footer */}
      <footer
        id="privacy-footer"
        className={`border-t border-slate-200 bg-white py-5 text-xs text-slate-500 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400 ${
          audioObjectUrl && analysis ? 'mb-16' : ''
        }`}
      >
        <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-2 px-4 sm:flex-row sm:items-center sm:px-6">
          <p>
            <span className="mr-1.5" aria-hidden="true">🔒</span>
            Audio files are processed strictly in memory and never written to disk or retained on the server.
          </p>
          <p className="shrink-0">
            CallLens · Sales &amp; Discovery Call Analyzer
          </p>
        </div>
      </footer>

      {analysis && audioObjectUrl && (
        <AudioPlayerBar
          sourceName={analysis.sourceName}
          currentTime={currentTime}
          duration={audioDuration || analysis.metrics.durationSec}
          isPlaying={isPlaying}
          playbackRate={playbackRate}
          isMuted={isMuted}
          onTogglePlay={handleTogglePlay}
          onSeek={(sec) => handleSeek(sec)}
          onSkip={handleSkip}
          onRateChange={handleRateChange}
          onToggleMute={handleToggleMute}
        />
      )}
    </div>
  );
}
