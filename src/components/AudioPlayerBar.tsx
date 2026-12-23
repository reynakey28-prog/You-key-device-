import { useState } from 'react';
import { formatTime } from '../utils/privacy.ts';

interface AudioPlayerBarProps {
  sourceName: string;
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  playbackRate: number;
  isMuted: boolean;
  onTogglePlay: () => void;
  onSeek: (sec: number) => void;
  onSkip: (deltaSec: number) => void;
  onRateChange: (rate: number) => void;
  onToggleMute: () => void;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

export function AudioPlayerBar({
  sourceName,
  currentTime,
  duration,
  isPlaying,
  playbackRate,
  isMuted,
  onTogglePlay,
  onSeek,
  onSkip,
  onRateChange,
  onToggleMute,
}: AudioPlayerBarProps) {
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubValue, setScrubValue] = useState(0);

  const safeDuration = Math.max(duration, 0.1);
  const displayedTime = isScrubbing ? scrubValue : currentTime;

  return (
    <div className="fixed inset-x-0 bottom-0 z-30 border-t border-slate-200 bg-white/95 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-2.5 sm:gap-5 sm:px-6">
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => onSkip(-10)}
            aria-label="Back 10 seconds"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-sm hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:hover:bg-slate-800"
          >
            <span aria-hidden="true">⏪</span>
          </button>
          <button
            type="button"
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause audio' : 'Play audio'}
            className="flex h-10 w-10 items-center justify-center rounded-lg bg-blue-600 text-sm text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
          >
            <span aria-hidden="true">{isPlaying ? '⏸️' : '▶️'}</span>
          </button>
          <button
            type="button"
            onClick={() => onSkip(10)}
            aria-label="Forward 10 seconds"
            className="flex h-9 w-9 items-center justify-center rounded-lg text-sm hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:hover:bg-slate-800"
          >
            <span aria-hidden="true">⏩</span>
          </button>
        </div>

        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="truncate font-medium text-slate-700 dark:text-slate-300">{sourceName}</span>
            <span className="shrink-0 font-mono text-slate-500 tabular-nums dark:text-slate-400">
              {formatTime(displayedTime)} / {formatTime(duration)}
            </span>
          </div>
          <input
            type="range"
            min={0}
            max={safeDuration}
            step={0.1}
            value={Math.min(displayedTime, safeDuration)}
            aria-label="Seek audio position"
            onChange={(e) => {
              const val = Number(e.target.value);
              setIsScrubbing(true);
              setScrubValue(val);
              onSeek(val);
            }}
            onMouseUp={() => setIsScrubbing(false)}
            onTouchEnd={() => setIsScrubbing(false)}
            onBlur={() => setIsScrubbing(false)}
            className="h-1.5 w-full cursor-pointer accent-blue-600"
          />
        </div>

        <div className="hidden shrink-0 items-center gap-2 sm:flex">
          <select
            value={playbackRate}
            aria-label="Playback speed"
            onChange={(e) => onRateChange(Number(e.target.value))}
            className="h-8 rounded-md border border-slate-200 bg-slate-50 px-2 font-mono text-xs font-medium text-slate-700 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
          >
            {SPEED_OPTIONS.map((rate) => (
              <option key={rate} value={rate}>
                {rate}x
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={onToggleMute}
            aria-label={isMuted ? 'Unmute' : 'Mute'}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-sm hover:bg-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:hover:bg-slate-800"
          >
            <span aria-hidden="true">{isMuted ? '🔇' : '🔊'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
