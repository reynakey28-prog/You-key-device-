import React, { useEffect, useRef, useState } from 'react';
import type { AnalyzeOptions, CallAnalysis, CallType } from '../types/call.ts';
import { formatCallType, formatTime } from '../utils/privacy.ts';

type InputMode = 'upload' | 'record' | 'transcript';

interface UploadWorkspaceProps {
  isAnalyzing: boolean;
  analyzeStage: string;
  errorMessage: string | null;
  onDismissError: () => void;
  onAnalyzeAudio: (file: File, durationSec: number, options: AnalyzeOptions) => void;
  onAnalyzeTranscript: (text: string, sourceName: string, options: AnalyzeOptions) => void;
  saveHistoryLocally: boolean;
  onToggleSaveHistory: (next: boolean) => void;
  history: CallAnalysis[];
  onLoadHistoryItem: (item: CallAnalysis) => void;
  onDeleteHistoryItem: (id: string) => void;
  onClearAllHistory: () => void;
}

const ACCEPTED_AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.mp4', '.aac', '.webm', '.ogg', '.opus', '.flac'];
const MAX_FILE_BYTES = 20 * 1024 * 1024;

function isAcceptedAudioFile(file: File): boolean {
  const mime = (file.type || '').toLowerCase();
  if (mime.startsWith('audio/') || mime === 'video/webm' || mime === 'video/mp4') return true;
  const lower = file.name.toLowerCase();
  return ACCEPTED_AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

function readAudioDuration(file: File): Promise<number> {
  return new Promise((resolve) => {
    const tempUrl = URL.createObjectURL(file);
    const audio = new Audio();
    audio.preload = 'metadata';

    const finish = (value: number) => {
      audio.src = '';
      URL.revokeObjectURL(tempUrl);
      resolve(Number.isFinite(value) && value > 0 ? value : 0);
    };

    const timer = window.setTimeout(() => finish(0), 4000);
    audio.onloadedmetadata = () => {
      window.clearTimeout(timer);
      finish(audio.duration);
    };
    audio.onerror = () => {
      window.clearTimeout(timer);
      finish(0);
    };
    audio.src = tempUrl;
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function UploadWorkspace({
  isAnalyzing,
  analyzeStage,
  errorMessage,
  onDismissError,
  onAnalyzeAudio,
  onAnalyzeTranscript,
  saveHistoryLocally,
  onToggleSaveHistory,
  history,
  onLoadHistoryItem,
  onDeleteHistoryItem,
  onClearAllHistory,
}: UploadWorkspaceProps) {
  const [mode, setMode] = useState<InputMode>('upload');
  const [isDragging, setIsDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedDuration, setSelectedDuration] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);

  // Transcript mode state
  const [transcriptText, setTranscriptText] = useState('');
  const [transcriptName, setTranscriptName] = useState('pasted-call-transcript.txt');

  // Options state
  const [callContext, setCallContext] = useState<'auto' | CallType>('auto');
  const [speakerCountHint, setSpeakerCountHint] = useState<'auto' | '2' | '3' | '4+'>('auto');
  const [repNameHint, setRepNameHint] = useState('');
  const [languageHint, setLanguageHint] = useState('Auto-detect');
  const [consentChecked, setConsentChecked] = useState(true);

  // Live microphone recording state
  const [recordingState, setRecordingState] = useState<'idle' | 'recording' | 'paused'>('idle');
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [audioLevels, setAudioLevels] = useState<number[]>(Array(20).fill(14));
  const [recordedBlobFile, setRecordedBlobFile] = useState<File | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const textFileInputRef = useRef<HTMLInputElement>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const recordTimerRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const stopMeterAndStream = () => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (recordTimerRef.current !== null) {
      window.clearInterval(recordTimerRef.current);
      recordTimerRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => {});
      audioCtxRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    setAudioLevels(Array(20).fill(14));
  };

  useEffect(() => {
    return () => {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
      stopMeterAndStream();
    };
  }, []);

  const handleFileSelection = async (file: File | null) => {
    setLocalError(null);
    onDismissError();
    if (!file) return;

    if (!isAcceptedAudioFile(file)) {
      setLocalError('Unsupported format. Please choose an MP3, WAV, M4A, WebM, OGG, FLAC, or AAC recording.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setLocalError(`File is ${formatBytes(file.size)}. Maximum supported upload size is 20 MB.`);
      return;
    }
    if (file.size < 100) {
      setLocalError('This audio file appears empty or corrupted.');
      return;
    }

    setSelectedFile(file);
    const dur = await readAudioDuration(file);
    setSelectedDuration(dur);
  };

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const dropped = e.dataTransfer.files?.[0];
    if (dropped) {
      void handleFileSelection(dropped);
    }
  };

  const handleStartRecording = async () => {
    setLocalError(null);
    onDismissError();
    setRecordedBlobFile(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setLocalError('Live audio recording is not available in this browser. Please upload an audio file instead.');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      mediaStreamRef.current = stream;
      recordedChunksRef.current = [];

      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
      const chosenType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const recorder = chosenType ? new MediaRecorder(stream, { mimeType: chosenType }) : new MediaRecorder(stream);
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          recordedChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const mime = recorder.mimeType || 'audio/webm';
        const ext = mime.includes('mp4') ? 'm4a' : mime.includes('ogg') ? 'ogg' : 'webm';
        const blob = new Blob(recordedChunksRef.current, { type: mime });
        const stamp = new Date().toISOString().slice(11, 19).replace(/:/g, '-');
        const file = new File([blob], `call-recording-${stamp}.${ext}`, { type: mime });
        setRecordedBlobFile(file);
        setRecordingState('idle');
        stopMeterAndStream();
      };

      recorder.start(500);
      setRecordingState('recording');
      setRecordSeconds(0);

      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((prev) => prev + 1);
      }, 1000);

      // Lightweight visual level bars using Web Audio API (no SVG)
      const AudioContextCtor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioContextCtor) {
        const ctx = new AudioContextCtor();
        audioCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        source.connect(analyser);
        const data = new Uint8Array(analyser.frequencyBinCount);

        const updateLevels = () => {
          analyser.getByteFrequencyData(data);
          const next = Array.from({ length: 20 }, (_, idx) => {
            const val = data[idx % data.length] ?? 0;
            return Math.max(12, Math.min(100, Math.round((val / 255) * 100)));
          });
          setAudioLevels(next);
          rafRef.current = requestAnimationFrame(updateLevels);
        };
        rafRef.current = requestAnimationFrame(updateLevels);
      }
    } catch {
      stopMeterAndStream();
      setLocalError('Microphone permission was denied or unavailable. Check browser permissions or upload a recording.');
    }
  };

  const handleTogglePauseRecording = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      rec.pause();
      setRecordingState('paused');
      if (recordTimerRef.current !== null) {
        window.clearInterval(recordTimerRef.current);
        recordTimerRef.current = null;
      }
    } else if (rec.state === 'paused') {
      rec.resume();
      setRecordingState('recording');
      recordTimerRef.current = window.setInterval(() => {
        setRecordSeconds((prev) => prev + 1);
      }, 1000);
    }
  };

  const handleStopRecording = () => {
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    }
  };

  const handleTextFileUpload = (file: File | null) => {
    if (!file) return;
    setLocalError(null);
    if (file.size > 512 * 1024) {
      setLocalError('Transcript file must be under 512 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const content = typeof reader.result === 'string' ? reader.result : '';
      setTranscriptText(content);
      setTranscriptName(file.name);
    };
    reader.onerror = () => setLocalError('Could not read the selected text file.');
    reader.readAsText(file);
  };

  const optionsPayload: AnalyzeOptions = {
    callContext,
    speakerCountHint,
    languageHint,
    repNameHint: repNameHint.trim(),
  };

  const handleSubmit = () => {
    setLocalError(null);
    onDismissError();
    if (!consentChecked) {
      setLocalError('Please confirm that participants consented to recording and analysis.');
      return;
    }

    if (mode === 'upload') {
      if (!selectedFile) {
        setLocalError('Choose or drop an audio recording first.');
        return;
      }
      onAnalyzeAudio(selectedFile, selectedDuration, optionsPayload);
      return;
    }

    if (mode === 'record') {
      if (!recordedBlobFile) {
        setLocalError('Record a call segment and stop recording before analyzing.');
        return;
      }
      if (recordedBlobFile.size > MAX_FILE_BYTES) {
        setLocalError('Recorded audio exceeds the 20 MB limit.');
        return;
      }
      onAnalyzeAudio(recordedBlobFile, recordSeconds, optionsPayload);
      return;
    }

    const trimmed = transcriptText.trim();
    if (trimmed.length < 20) {
      setLocalError('Please paste at least 20 characters of conversation transcript.');
      return;
    }
    onAnalyzeTranscript(trimmed, transcriptName, optionsPayload);
  };

  const activeError = errorMessage || localError;
  const canSubmit =
    !isAnalyzing &&
    consentChecked &&
    ((mode === 'upload' && Boolean(selectedFile)) ||
      (mode === 'record' && Boolean(recordedBlobFile) && recordingState === 'idle') ||
      (mode === 'transcript' && transcriptText.trim().length >= 20));

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-10 sm:px-6 lg:py-14">
      <div className="mb-10 max-w-2xl">
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 dark:text-slate-50 sm:text-4xl">
          Turn every discovery call into clear coaching
        </h1>
        <p className="mt-3 text-base leading-relaxed text-slate-600 dark:text-slate-400">
          Upload a recording, capture live audio, or paste a transcript to generate a speaker-labeled transcript,
          engagement timeline, and a grounded 3-wins / 3-opportunities coaching card.
        </p>
      </div>

      {/* Main single-elevation intake panel */}
      <div className="rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
        {/* Segmented mode selector */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4 dark:border-slate-800 sm:px-6">
          <div
            role="tablist"
            aria-label="Input source"
            className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-800"
          >
            {(
              [
                { id: 'upload', label: 'Upload Audio', emoji: '📁' },
                { id: 'record', label: 'Record Live', emoji: '🎙️' },
                { id: 'transcript', label: 'Paste Transcript', emoji: '📝' },
              ] as const
            ).map((tab) => {
              const active = mode === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setMode(tab.id);
                    setLocalError(null);
                  }}
                  disabled={isAnalyzing}
                  className={`whitespace-nowrap shrink-0 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors calllens-ease focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50 ${
                    active
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-950 dark:text-slate-50'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                  }`}
                >
                  <span className="mr-1.5" aria-hidden="true">{tab.emoji}</span>
                  {tab.label}
                </button>
              );
            })}
          </div>

          <span className="text-xs text-slate-500 dark:text-slate-400">
            <span aria-hidden="true">🔒</span> Zero server storage · In-memory processing
          </span>
        </div>

        <div className="p-5 sm:p-6">
          {/* Active input surface */}
          {isAnalyzing ? (
            <div className="flex flex-col items-center justify-center rounded-lg border border-slate-200 bg-slate-50 px-6 py-14 text-center dark:border-slate-800 dark:bg-slate-950/60">
              <div className="mb-5 flex h-10 items-end gap-1.5" aria-hidden="true">
                {[0, 1, 2, 3, 4, 5, 6].map((idx) => (
                  <span
                    key={idx}
                    className="analyze-bar w-1.5 rounded-sm bg-blue-600 dark:bg-blue-400"
                    style={{
                      height: `${20 + ((idx * 11) % 22)}px`,
                      animationDelay: `${idx * 0.12}s`,
                    }}
                  />
                ))}
              </div>
              <h2 className="text-lg font-semibold text-slate-900 dark:text-slate-100">
                {analyzeStage || 'Analyzing your call...'}
              </h2>
              <p className="mt-2 max-w-md text-sm text-slate-600 dark:text-slate-400">
                Separating speakers, mapping engagement across the timeline, and grounding your 3 wins and 3 opportunities in verbatim quotes.
              </p>
            </div>
          ) : mode === 'upload' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors calllens-ease ${
                isDragging
                  ? 'border-blue-600 bg-blue-50/70 dark:border-blue-400 dark:bg-blue-950/30'
                  : 'border-slate-300 bg-slate-50/60 hover:border-slate-400 dark:border-slate-700 dark:bg-slate-950/40 dark:hover:border-slate-600'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.mp4,.aac,.webm,.ogg,.opus,.flac"
                className="hidden"
                onChange={(e) => {
                  const chosen = e.target.files?.[0] ?? null;
                  void handleFileSelection(chosen);
                  e.target.value = '';
                }}
              />

              {selectedFile ? (
                <div className="mx-auto flex max-w-xl flex-col items-center gap-3">
                  <span className="text-3xl" aria-hidden="true">🎵</span>
                  <div className="min-w-0 max-w-full">
                    <p className="truncate text-base font-semibold text-slate-900 dark:text-slate-50">
                      {selectedFile.name}
                    </p>
                    <p className="mt-1 font-mono text-xs text-slate-500 tabular-nums dark:text-slate-400">
                      {formatBytes(selectedFile.size)}
                      {selectedDuration > 0 ? ` · ${formatTime(selectedDuration)}` : ''}
                      {selectedFile.type ? ` · ${selectedFile.type}` : ''}
                    </p>
                  </div>
                  <div className="mt-2 flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      Replace file
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedFile(null);
                        setSelectedDuration(0);
                      }}
                      className="whitespace-nowrap rounded-lg px-3 py-2 text-xs font-semibold text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400"
                    >
                      <span className="mr-1" aria-hidden="true">🗑️</span>Remove
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mx-auto flex max-w-md flex-col items-center">
                  <span className="text-3xl" aria-hidden="true">🎧</span>
                  <h2 className="mt-3 text-base font-semibold text-slate-900 dark:text-slate-100">
                    Drop your call recording here
                  </h2>
                  <p className="mt-1.5 text-sm text-slate-500 dark:text-slate-400">
                    MP3, WAV, M4A, WebM, OGG, FLAC, or AAC · up to 20 MB
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-5 whitespace-nowrap rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                  >
                    Browse audio file
                  </button>
                </div>
              )}
            </div>
          ) : mode === 'record' ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-6 py-8 text-center dark:border-slate-800 dark:bg-slate-950/50">
              {/* Live CSS frequency level bars */}
              <div className="mx-auto mb-5 flex h-16 max-w-xs items-end justify-center gap-1" aria-hidden="true">
                {audioLevels.map((lvl, idx) => (
                  <span
                    key={idx}
                    className={`w-2 rounded-sm transition-transform duration-75 ${
                      recordingState === 'recording'
                        ? 'bg-blue-600 dark:bg-blue-400'
                        : 'bg-slate-300 dark:bg-slate-700'
                    }`}
                    style={{ height: `${Math.max(10, Math.round(lvl * 0.62))}px` }}
                  />
                ))}
              </div>

              <p className="font-mono text-2xl font-semibold text-slate-900 tabular-nums dark:text-slate-50">
                {formatTime(recordSeconds)}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {recordingState === 'recording'
                  ? 'Recording in progress — audio stays in browser memory'
                  : recordingState === 'paused'
                    ? 'Recording paused'
                    : recordedBlobFile
                      ? `Ready to analyze · ${formatBytes(recordedBlobFile.size)}`
                      : 'Click start to capture microphone audio directly'}
              </p>

              <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
                {recordingState === 'idle' ? (
                  <>
                    <button
                      type="button"
                      onClick={() => void handleStartRecording()}
                      className="whitespace-nowrap rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                    >
                      <span className="mr-1.5" aria-hidden="true">🎙️</span>
                      {recordedBlobFile ? 'Record again' : 'Start recording'}
                    </button>
                    {recordedBlobFile && (
                      <button
                        type="button"
                        onClick={() => {
                          setRecordedBlobFile(null);
                          setRecordSeconds(0);
                        }}
                        className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                      >
                        <span className="mr-1.5" aria-hidden="true">🗑️</span>Discard clip
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={handleTogglePauseRecording}
                      className="whitespace-nowrap rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                    >
                      <span className="mr-1.5" aria-hidden="true">{recordingState === 'paused' ? '▶️' : '⏸️'}</span>
                      {recordingState === 'paused' ? 'Resume' : 'Pause'}
                    </button>
                    <button
                      type="button"
                      onClick={handleStopRecording}
                      className="whitespace-nowrap rounded-lg bg-rose-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-rose-700"
                    >
                      <span className="mr-1.5" aria-hidden="true">⏹️</span>Stop recording
                    </button>
                  </>
                )}
              </div>
            </div>
          ) : (
            <div>
              <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
                <label htmlFor="transcript-input" className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Call transcript
                </label>
                <div className="flex items-center gap-3">
                  <input
                    ref={textFileInputRef}
                    type="file"
                    accept=".txt,.vtt,.srt,.md"
                    className="hidden"
                    onChange={(e) => {
                      handleTextFileUpload(e.target.files?.[0] ?? null);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => textFileInputRef.current?.click()}
                    className="whitespace-nowrap text-xs font-semibold text-blue-700 hover:underline dark:text-blue-400"
                  >
                    <span className="mr-1" aria-hidden="true">📄</span>Load .txt / .vtt / .srt
                  </button>
                  {transcriptText && (
                    <button
                      type="button"
                      onClick={() => setTranscriptText('')}
                      className="whitespace-nowrap text-xs font-semibold text-slate-500 hover:text-rose-600 dark:text-slate-400"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
              <textarea
                id="transcript-input"
                rows={7}
                value={transcriptText}
                onChange={(e) => setTranscriptText(e.target.value)}
                placeholder={'[00:00] Rep: Thanks for making time today—what prompted you to look into this now?\n[00:14] Prospect: Honestly, our onboarding team is spending six hours a week reconciling call notes manually...'}
                className="w-full rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm leading-relaxed text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
              />
              <div className="mt-2 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span className="truncate">{transcriptName}</span>
                <span className="font-mono tabular-nums">{transcriptText.length.toLocaleString()} chars</span>
              </div>
            </div>
          )}

          {/* Compact analysis context row */}
          <div className="mt-6 grid grid-cols-1 gap-4 border-t border-slate-200 pt-5 dark:border-slate-800 sm:grid-cols-2 lg:grid-cols-4">
            <label className="flex flex-col gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              Call type
              <select
                value={callContext}
                onChange={(e) => setCallContext(e.target.value as 'auto' | CallType)}
                disabled={isAnalyzing}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="auto">Auto-detect</option>
                <option value="sales_discovery">Sales Discovery</option>
                <option value="product_demo">Product Demo</option>
                <option value="follow_up">Follow-Up</option>
                <option value="closing">Closing Call</option>
                <option value="customer_interview">Customer Interview</option>
                <option value="account_review">Account Review</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              Speakers
              <select
                value={speakerCountHint}
                onChange={(e) => setSpeakerCountHint(e.target.value as 'auto' | '2' | '3' | '4+')}
                disabled={isAnalyzing}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="auto">Auto-detect</option>
                <option value="2">2 speakers</option>
                <option value="3">3 speakers</option>
                <option value="4+">4+ speakers</option>
              </select>
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              Rep / host name (optional)
              <input
                type="text"
                maxLength={60}
                value={repNameHint}
                onChange={(e) => setRepNameHint(e.target.value)}
                disabled={isAnalyzing}
                placeholder="e.g. Jordan"
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500"
              />
            </label>

            <label className="flex flex-col gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-400">
              Language
              <select
                value={languageHint}
                onChange={(e) => setLanguageHint(e.target.value)}
                disabled={isAnalyzing}
                className="h-10 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-900 focus:border-blue-600 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              >
                <option value="Auto-detect">Auto-detect</option>
                <option value="English">English</option>
                <option value="Spanish">Spanish</option>
                <option value="French">French</option>
                <option value="German">German</option>
                <option value="Portuguese">Portuguese</option>
              </select>
            </label>
          </div>

          {activeError && (
            <div
              role="alert"
              className="mt-5 flex items-start justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/50 dark:text-rose-200"
            >
              <span>
                <span className="mr-1.5" aria-hidden="true">⚠️</span>
                {activeError}
              </span>
              <button
                type="button"
                onClick={() => {
                  setLocalError(null);
                  onDismissError();
                }}
                className="shrink-0 text-xs font-semibold hover:underline"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Action footer with consent & opt-in local history */}
          <div className="mt-6 flex flex-col gap-4 border-t border-slate-200 pt-5 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-col gap-2 text-xs text-slate-600 dark:text-slate-400">
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={consentChecked}
                  onChange={(e) => setConsentChecked(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                />
                <span>I confirm call participants consented to recording and analysis.</span>
              </label>
              <label className="inline-flex cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={saveHistoryLocally}
                  onChange={(e) => onToggleSaveHistory(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-300 accent-blue-600"
                />
                <span>Save text-only report history in this browser (never saves audio).</span>
              </label>
            </div>

            <button
              type="button"
              onClick={handleSubmit}
              disabled={!canSubmit}
              className="min-h-[44px] whitespace-nowrap shrink-0 rounded-lg bg-blue-600 px-6 py-2.5 text-sm font-semibold text-white transition-colors calllens-ease hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45 dark:focus-visible:ring-offset-slate-900"
            >
              <span className="mr-1.5" aria-hidden="true">✨</span>
              {isAnalyzing ? 'Analyzing...' : 'Analyze Call'}
            </button>
          </div>
        </div>
      </div>

      {/* What you get — clean 3-column unboxed overview (no card sandwiches) */}
      <div className="mt-10 grid grid-cols-1 gap-8 border-t border-slate-200 pt-8 dark:border-slate-800 md:grid-cols-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            <span className="mr-1.5" aria-hidden="true">🗣️</span>Speaker-labeled transcript
          </h3>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Synced to audio playback with speaker rename, search, and filters for objections, questions, and buying signals.
          </p>
        </div>
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            <span className="mr-1.5" aria-hidden="true">📊</span>Engagement timeline
          </h3>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Visualizes rep-vs-prospect talk balance and momentum across the call so you can jump straight to turning points.
          </p>
        </div>
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            <span className="mr-1.5" aria-hidden="true">🏆</span>3 wins &amp; 3 opportunities
          </h3>
          <p className="mt-1.5 text-sm leading-relaxed text-slate-600 dark:text-slate-400">
            Actionable coaching grounded in verbatim call quotes with concrete follow-up questions ready to copy.
          </p>
        </div>
      </div>

      {/* Optional local-only report history */}
      {history.length > 0 && (
        <section className="mt-10 border-t border-slate-200 pt-8 dark:border-slate-800">
          <div className="mb-4 flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Recent local reports
            </h2>
            <button
              type="button"
              onClick={onClearAllHistory}
              className="whitespace-nowrap text-xs font-semibold text-slate-500 hover:text-rose-600 dark:text-slate-400 dark:hover:text-rose-400"
            >
              <span className="mr-1" aria-hidden="true">🗑️</span>Clear local history
            </button>
          </div>
          <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-900">
            {history.map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-4 px-5 py-3.5 hover:bg-slate-50 dark:hover:bg-slate-800/60"
              >
                <button
                  type="button"
                  onClick={() => onLoadHistoryItem(item)}
                  className="min-w-0 flex-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600"
                >
                  <p className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {item.callTitle}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                    {formatCallType(item.callType)}
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">{formatTime(item.metrics.durationSec)}</span>
                    <span className="mx-1.5" aria-hidden="true">·</span>
                    Rep {item.metrics.repTalkPercent}% / Prospect {item.metrics.prospectTalkPercent}%
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteHistoryItem(item.id)}
                  aria-label={`Delete ${item.callTitle}`}
                  className="shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-950/50 dark:hover:text-rose-300"
                >
                  <span aria-hidden="true">🗑️</span>
                </button>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
