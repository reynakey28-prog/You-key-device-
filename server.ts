import 'dotenv/config';
import express, { type Request, type Response, type NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';
import { createServer as createViteServer } from 'vite';

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_AUDIO_BYTES = 20 * 1024 * 1024; // 20 MB bounded in-memory upload
const MAX_TRANSCRIPT_CHARS = 180_000;
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 20;

// Shared Gemini client for structured analysis (default v1beta on SDK 2.x).
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Dedicated v1beta audio client required for gemini-3.5-transcribe.
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/wave',
  'audio/mp4',
  'audio/x-m4a',
  'audio/m4a',
  'audio/aac',
  'audio/webm',
  'audio/ogg',
  'audio/flac',
  'audio/x-flac',
  'video/webm',
  'video/mp4',
]);

const EXTENSION_TO_MIME: Record<string, string> = {
  '.mp3': 'audio/mp3',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.flac': 'audio/flac',
};

function normalizeAudioMime(rawMime: string, filename: string): string | null {
  const lower = rawMime.toLowerCase().split(';')[0].trim();
  if (lower === 'audio/mpeg' || lower === 'audio/mp3') return 'audio/mp3';
  if (lower === 'audio/x-wav' || lower === 'audio/wave' || lower === 'audio/wav') return 'audio/wav';
  if (lower === 'audio/x-m4a' || lower === 'audio/m4a' || lower === 'audio/mp4' || lower === 'video/mp4') {
    return 'audio/mp4';
  }
  if (lower === 'audio/webm' || lower === 'video/webm') return 'audio/webm';
  if (lower === 'audio/x-flac' || lower === 'audio/flac') return 'audio/flac';
  if (lower === 'audio/ogg' || lower === 'audio/aac') return lower;

  const ext = path.extname(filename.toLowerCase());
  return EXTENSION_TO_MIME[ext] ?? null;
}

/**
 * Lightweight magic-byte check to ensure uploaded buffers resemble genuine
 * audio/media containers rather than disguised HTML, scripts, or executables.
 */
function hasValidAudioSignature(buf: Buffer): boolean {
  if (buf.length < 12) return false;
  const b0 = buf[0];
  const b1 = buf[1];
  const b2 = buf[2];
  const b3 = buf[3];

  // RIFF....WAVE
  if (b0 === 0x52 && b1 === 0x49 && b2 === 0x46 && b3 === 0x46 && buf.slice(8, 12).toString('ascii') === 'WAVE') {
    return true;
  }
  // ID3 tag or MP3/AAC ADTS frame sync
  if (b0 === 0x49 && b1 === 0x44 && b2 === 0x33) return true;
  if (b0 === 0xff && (b1 & 0xe0) === 0xe0) return true;
  // OggS
  if (b0 === 0x4f && b1 === 0x67 && b2 === 0x67 && b3 === 0x53) return true;
  // fLaC
  if (b0 === 0x66 && b1 === 0x4c && b2 === 0x61 && b3 === 0x43) return true;
  // Matroska / WebM EBML header
  if (b0 === 0x1a && b1 === 0x45 && b2 === 0xdf && b3 === 0xa3) return true;
  // ISO BMFF (M4A / MP4) 'ftyp' at offset 4
  if (buf.slice(4, 8).toString('ascii') === 'ftyp') return true;

  // Reject clear text/HTML/script payloads even if renamed to .mp3
  const headText = buf.slice(0, 64).toString('utf8').trimStart().toLowerCase();
  if (
    headText.startsWith('<!doctype') ||
    headText.startsWith('<html') ||
    headText.startsWith('<script') ||
    headText.startsWith('<?xml') ||
    headText.startsWith('{"')
  ) {
    return false;
  }
  // Allow rare valid ADIF/raw audio containers if non-ASCII binary
  const sample = buf.slice(0, 32);
  let nonPrintable = 0;
  for (let i = 0; i < sample.length; i += 1) {
    const code = sample[i];
    if (code < 9 || (code > 13 && code < 32) || code > 126) nonPrintable += 1;
  }
  return nonPrintable >= 4;
}

function sanitizeDisplayName(name: string): string {
  const base = path.basename(String(name || 'call-recording'));
  const clean = base.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]+/g, '').trim();
  return (clean || 'call-recording').slice(0, 100);
}

// Per-IP sliding window rate limiter (bounded map size to prevent memory growth).
const rateBuckets = new Map<string, number[]>();
function checkRateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip = (req.ip || req.socket.remoteAddress || 'unknown').slice(0, 64);
  const now = Date.now();
  const timestamps = (rateBuckets.get(ip) ?? []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
  if (timestamps.length >= RATE_LIMIT_MAX_REQUESTS) {
    res.status(429).json({
      error: 'Too many analysis requests in a short period. Please wait a minute and try again.',
    });
    return;
  }
  timestamps.push(now);
  rateBuckets.set(ip, timestamps);
  if (rateBuckets.size > 500) {
    for (const [key, list] of rateBuckets.entries()) {
      const fresh = list.filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) rateBuckets.delete(key);
      else rateBuckets.set(key, fresh);
    }
  }
  next();
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_AUDIO_BYTES,
    files: 1,
    fields: 10,
    fieldSize: 2048,
  },
  fileFilter: (_req, file, cb) => {
    const lowerMime = (file.mimetype || '').toLowerCase().split(';')[0].trim();
    const ext = path.extname((file.originalname || '').toLowerCase());
    if (ALLOWED_AUDIO_MIMES.has(lowerMime) || ext in EXTENSION_TO_MIME) {
      cb(null, true);
      return;
    }
    cb(new Error('Unsupported audio format. Please upload MP3, WAV, M4A, WebM, OGG, FLAC, or AAC.'));
  },
});

const CALL_TYPE_ENUM = z.enum([
  'sales_discovery',
  'product_demo',
  'follow_up',
  'closing',
  'customer_interview',
  'account_review',
  'other',
]);

const ROLE_ENUM = z.enum(['rep', 'prospect', 'host', 'participant']);
const SENTIMENT_ENUM = z.enum(['positive', 'neutral', 'cautious', 'negative']);
const MOMENT_TAG_ENUM = z.enum([
  'none',
  'question',
  'open_question',
  'objection',
  'buying_signal',
  'pain_point',
  'next_step',
  'monologue',
]);

const OptionsSchema = z.object({
  callContext: z.union([z.literal('auto'), CALL_TYPE_ENUM]).default('auto'),
  speakerCountHint: z.enum(['auto', '2', '3', '4+']).default('auto'),
  languageHint: z.string().trim().max(40).default('Auto-detect'),
  repNameHint: z.string().trim().max(60).default(''),
});

const AnalyzeTranscriptBodySchema = z.object({
  transcript: z.string().trim().min(20, 'Please enter at least 20 characters of transcript text.').max(MAX_TRANSCRIPT_CHARS),
  sourceName: z.string().trim().max(100).optional(),
  durationSec: z.number().finite().min(0).max(14_400).optional(),
  options: OptionsSchema.optional(),
});

const GeminiSegmentSchema = z.object({
  speakerId: z.string().min(1).max(32),
  speakerLabel: z.string().min(1).max(60),
  role: ROLE_ENUM,
  startSec: z.number().finite().min(0),
  endSec: z.number().finite().min(0),
  text: z.string().min(1).max(4000),
  engagement: z.number().finite().min(0).max(100),
  sentiment: SENTIMENT_ENUM,
  momentTag: MOMENT_TAG_ENUM,
});

const GeminiCoachingItemSchema = z.object({
  title: z.string().min(1).max(100),
  category: z.string().min(1).max(40),
  timestampSec: z.number().finite().min(0),
  quote: z.string().max(400),
  explanation: z.string().min(1).max(600),
  action: z.string().min(1).max(400),
});

const GeminiAnalysisSchema = z.object({
  callType: CALL_TYPE_ENUM,
  callTitle: z.string().min(1).max(100),
  executiveSummary: z.string().min(1).max(900),
  discoveredPainPoints: z.array(z.string().max(240)).max(6),
  agreedNextSteps: z.array(z.string().max(240)).max(6),
  openRisks: z.array(z.string().max(240)).max(6),
  transcript: z.array(GeminiSegmentSchema).min(1).max(500),
  wins: z.array(GeminiCoachingItemSchema).min(1).max(5),
  opportunities: z.array(GeminiCoachingItemSchema).min(1).max(5),
});

const CALL_ANALYSIS_JSON_SCHEMA = {
  type: 'object',
  properties: {
    callType: {
      type: 'string',
      enum: [
        'sales_discovery',
        'product_demo',
        'follow_up',
        'closing',
        'customer_interview',
        'account_review',
        'other',
      ],
    },
    callTitle: { type: 'string', description: 'Concise 4-8 word descriptive title for this call.' },
    executiveSummary: { type: 'string', description: '2-3 sentence summary of what happened and outcome.' },
    discoveredPainPoints: { type: 'array', items: { type: 'string' } },
    agreedNextSteps: { type: 'array', items: { type: 'string' } },
    openRisks: { type: 'array', items: { type: 'string' } },
    transcript: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          speakerId: { type: 'string', description: 'Short stable ID like speaker_1 or speaker_2.' },
          speakerLabel: { type: 'string', description: 'Human-readable label such as "Alex (Rep)" or "Prospect".' },
          role: { type: 'string', enum: ['rep', 'prospect', 'host', 'participant'] },
          startSec: { type: 'number' },
          endSec: { type: 'number' },
          text: { type: 'string' },
          engagement: { type: 'number', description: '0-100 engagement score for this turn.' },
          sentiment: { type: 'string', enum: ['positive', 'neutral', 'cautious', 'negative'] },
          momentTag: {
            type: 'string',
            enum: [
              'none',
              'question',
              'open_question',
              'objection',
              'buying_signal',
              'pain_point',
              'next_step',
              'monologue',
            ],
          },
        },
        required: ['speakerId', 'speakerLabel', 'role', 'startSec', 'endSec', 'text', 'engagement', 'sentiment', 'momentTag'],
      },
    },
    wins: {
      type: 'array',
      description: 'Exactly 3 concrete strengths demonstrated by the rep/interviewer, grounded in verbatim quotes.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          category: { type: 'string' },
          timestampSec: { type: 'number' },
          quote: { type: 'string' },
          explanation: { type: 'string' },
          action: { type: 'string' },
        },
        required: ['title', 'category', 'timestampSec', 'quote', 'explanation', 'action'],
      },
    },
    opportunities: {
      type: 'array',
      description: 'Exactly 3 concrete coaching opportunities to improve, grounded in verbatim quotes with a better question or script.',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          category: { type: 'string' },
          timestampSec: { type: 'number' },
          quote: { type: 'string' },
          explanation: { type: 'string' },
          action: { type: 'string' },
        },
        required: ['title', 'category', 'timestampSec', 'quote', 'explanation', 'action'],
      },
    },
  },
  required: [
    'callType',
    'callTitle',
    'executiveSummary',
    'discoveredPainPoints',
    'agreedNextSteps',
    'openRisks',
    'transcript',
    'wins',
    'opportunities',
  ],
};

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function formatShortTime(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function buildFinalCallAnalysis(
  raw: z.infer<typeof GeminiAnalysisSchema>,
  meta: {
    sourceName: string;
    sourceType: 'audio' | 'transcript';
    knownDurationSec: number;
    hasTimestampsFromAudio: boolean;
  }
) {
  const maxSegmentEnd = raw.transcript.reduce((acc, s) => Math.max(acc, s.endSec, s.startSec), 0);
  const totalWordsAll = raw.transcript.reduce((acc, s) => acc + countWords(s.text), 0);
  const estimatedFromWords = Math.max(15, Math.round(totalWordsAll / 2.4)); // ~144 wpm fallback
  const durationSec =
    meta.knownDurationSec > 1
      ? Math.round(meta.knownDurationSec)
      : Math.max(Math.round(maxSegmentEnd), estimatedFromWords);

  // Normalize segment timestamps monotonically within [0, durationSec]
  let runningTime = 0;
  const scaleFactor =
    meta.knownDurationSec > 1 && maxSegmentEnd > 1 ? meta.knownDurationSec / maxSegmentEnd : 1;
  const useWordProportional = maxSegmentEnd <= 0.5 || !Number.isFinite(maxSegmentEnd);

  const transcript = raw.transcript.map((seg, idx) => {
    const words = Math.max(1, countWords(seg.text));
    let startSec: number;
    let endSec: number;

    if (useWordProportional) {
      startSec = runningTime;
      const segDur = (words / Math.max(1, totalWordsAll)) * durationSec;
      endSec = idx === raw.transcript.length - 1 ? durationSec : Math.min(durationSec, runningTime + Math.max(1, segDur));
      runningTime = endSec;
    } else {
      startSec = Math.max(runningTime, Math.min(durationSec, seg.startSec * scaleFactor));
      const rawEnd = Math.max(startSec + 0.5, seg.endSec * scaleFactor);
      endSec = idx === raw.transcript.length - 1 ? durationSec : Math.min(durationSec, rawEnd);
      if (endSec < startSec) endSec = startSec;
      runningTime = Math.min(durationSec, endSec);
    }

    const segDuration = Math.max(0.5, endSec - startSec);
    const isLongTurn = segDuration >= 45 || words >= 110;
    const momentTag = seg.momentTag === 'none' && isLongTurn ? 'monologue' : seg.momentTag;

    return {
      id: `seg-${idx + 1}`,
      speakerId: seg.speakerId.trim(),
      speakerLabel: seg.speakerLabel.trim(),
      role: seg.role,
      startSec: Number(startSec.toFixed(1)),
      endSec: Number(endSec.toFixed(1)),
      text: seg.text.trim(),
      engagement: Math.round(Math.max(5, Math.min(100, seg.engagement))),
      sentiment: seg.sentiment,
      momentTag,
    };
  });

  // Compute speaker profiles deterministically from normalized segments
  const speakerMap = new Map<
    string,
    {
      id: string;
      label: string;
      role: z.infer<typeof ROLE_ENUM>;
      talkTimeSec: number;
      wordCount: number;
      turnCount: number;
      questionCount: number;
    }
  >();

  let totalTalkTime = 0;
  let longestMonologueSec = 0;
  let longestMonologueSpeaker = transcript[0]?.speakerLabel ?? 'Speaker';
  let speakerSwitchCount = 0;
  let prevSpeakerId = '';
  let questionCount = 0;
  let openQuestionCount = 0;
  let objectionCount = 0;
  let buyingSignalCount = 0;
  let painPointCount = 0;
  let nextStepCount = 0;

  for (const seg of transcript) {
    const dur = Math.max(1, seg.endSec - seg.startSec);
    const words = countWords(seg.text);
    totalTalkTime += dur;

    if (prevSpeakerId && prevSpeakerId !== seg.speakerId) {
      speakerSwitchCount += 1;
    }
    prevSpeakerId = seg.speakerId;

    if (dur > longestMonologueSec) {
      longestMonologueSec = dur;
      longestMonologueSpeaker = seg.speakerLabel;
    }

    const isQuestion = seg.momentTag === 'question' || seg.momentTag === 'open_question' || seg.text.includes('?');
    if (isQuestion && (seg.role === 'rep' || seg.role === 'host')) {
      questionCount += 1;
      if (seg.momentTag === 'open_question') openQuestionCount += 1;
    }
    if (seg.momentTag === 'objection') objectionCount += 1;
    if (seg.momentTag === 'buying_signal') buyingSignalCount += 1;
    if (seg.momentTag === 'pain_point') painPointCount += 1;
    if (seg.momentTag === 'next_step') nextStepCount += 1;

    const existing = speakerMap.get(seg.speakerId);
    if (existing) {
      existing.talkTimeSec += dur;
      existing.wordCount += words;
      existing.turnCount += 1;
      if (isQuestion) existing.questionCount += 1;
    } else {
      speakerMap.set(seg.speakerId, {
        id: seg.speakerId,
        label: seg.speakerLabel,
        role: seg.role,
        talkTimeSec: dur,
        wordCount: words,
        turnCount: 1,
        questionCount: isQuestion ? 1 : 0,
      });
    }
  }

  const speakers = Array.from(speakerMap.values())
    .sort((a, b) => b.talkTimeSec - a.talkTimeSec)
    .map((sp) => ({
      ...sp,
      talkTimeSec: Math.round(sp.talkTimeSec),
      talkPercent: Math.round((sp.talkTimeSec / Math.max(1, totalTalkTime)) * 100),
    }));

  const repTalkTime = speakers
    .filter((s) => s.role === 'rep' || s.role === 'host')
    .reduce((acc, s) => acc + s.talkTimeSec, 0);
  const prospectTalkTime = speakers
    .filter((s) => s.role === 'prospect' || s.role === 'participant')
    .reduce((acc, s) => acc + s.talkTimeSec, 0);
  const combinedRoleTime = Math.max(1, repTalkTime + prospectTalkTime);
  const repTalkPercent = Math.round((repTalkTime / combinedRoleTime) * 100);
  const prospectTalkPercent = Math.max(0, 100 - repTalkPercent);

  // Build 12 to 24 engagement timeline buckets spanning the full call duration
  const bucketCount = Math.min(24, Math.max(10, Math.round(durationSec / 30)));
  const bucketSize = durationSec / bucketCount;
  const tagPriority: Record<string, number> = {
    buying_signal: 6,
    objection: 5,
    pain_point: 4,
    next_step: 3,
    open_question: 2,
    monologue: 2,
    question: 1,
    none: 0,
  };

  const timeline = Array.from({ length: bucketCount }, (_, i) => {
    const startSec = i * bucketSize;
    const endSec = i === bucketCount - 1 ? durationSec : (i + 1) * bucketSize;
    const overlapping = transcript.filter((seg) => seg.endSec >= startSec && seg.startSec <= endSec);

    if (overlapping.length === 0) {
      return {
        index: i,
        startSec: Number(startSec.toFixed(1)),
        endSec: Number(endSec.toFixed(1)),
        label: formatShortTime(startSec),
        engagement: 50,
        repShare: 50,
        prospectShare: 50,
        dominantTag: 'none' as const,
        highlightNote: 'Transition',
      };
    }

    let engSum = 0;
    let repDur = 0;
    let prospectDur = 0;
    let dominantTag: z.infer<typeof MOMENT_TAG_ENUM> = 'none';
    let highlightSeg = overlapping[0];

    for (const seg of overlapping) {
      const overlapDur = Math.max(0.2, Math.min(endSec, seg.endSec) - Math.max(startSec, seg.startSec));
      engSum += seg.engagement * overlapDur;
      if (seg.role === 'rep' || seg.role === 'host') repDur += overlapDur;
      else prospectDur += overlapDur;
      if ((tagPriority[seg.momentTag] ?? 0) >= (tagPriority[dominantTag] ?? 0)) {
        dominantTag = seg.momentTag;
        highlightSeg = seg;
      }
    }

    const totalOverlap = Math.max(0.2, repDur + prospectDur);
    const snippet = highlightSeg.text.length > 88 ? `${highlightSeg.text.slice(0, 85)}…` : highlightSeg.text;
    return {
      index: i,
      startSec: Number(startSec.toFixed(1)),
      endSec: Number(endSec.toFixed(1)),
      label: formatShortTime(startSec),
      engagement: Math.round(engSum / totalOverlap),
      repShare: Math.round((repDur / totalOverlap) * 100),
      prospectShare: Math.round((prospectDur / totalOverlap) * 100),
      dominantTag,
      highlightNote: `${highlightSeg.speakerLabel}: "${snippet}"`,
    };
  });

  const avgEngagement =
    transcript.length > 0
      ? Math.round(transcript.reduce((acc, s) => acc + s.engagement, 0) / transcript.length)
      : 0;

  // Ensure strictly 3 wins & 3 opportunities with clamped timestamps
  const normalizeCoaching = (items: z.infer<typeof GeminiCoachingItemSchema>[]) =>
    items.slice(0, 3).map((item, idx) => ({
      rank: (idx + 1) as 1 | 2 | 3,
      title: item.title.trim(),
      category: item.category.trim(),
      timestampSec: Number(Math.max(0, Math.min(durationSec, item.timestampSec * scaleFactor)).toFixed(1)),
      quote: item.quote.trim(),
      explanation: item.explanation.trim(),
      action: item.action.trim(),
    }));

  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    sourceName: meta.sourceName,
    sourceType: meta.sourceType,
    callType: raw.callType,
    callTitle: raw.callTitle.trim(),
    executiveSummary: raw.executiveSummary.trim(),
    discoveredPainPoints: raw.discoveredPainPoints.map((s) => s.trim()).filter(Boolean),
    agreedNextSteps: raw.agreedNextSteps.map((s) => s.trim()).filter(Boolean),
    openRisks: raw.openRisks.map((s) => s.trim()).filter(Boolean),
    speakers,
    transcript,
    timeline,
    wins: normalizeCoaching(raw.wins),
    opportunities: normalizeCoaching(raw.opportunities),
    metrics: {
      durationSec: Math.round(durationSec),
      totalWords: totalWordsAll,
      totalTurns: transcript.length,
      repTalkPercent,
      prospectTalkPercent,
      questionCount,
      openQuestionCount,
      longestMonologueSec: Math.round(longestMonologueSec),
      longestMonologueSpeaker,
      speakerSwitchCount,
      avgEngagement,
      objectionCount,
      buyingSignalCount,
      painPointCount,
      nextStepCount,
    },
    hasTimestampsFromAudio: meta.hasTimestampsFromAudio,
    privacyNote: 'Processed in memory with zero server-side storage or AI retention.',
  };
}

function mapGeminiError(err: unknown): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);
  const lower = rawMessage.toLowerCase();

  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 503,
      message: 'API key is not configured. Please check your key in Settings > Secrets.',
    };
  }
  if (lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return {
      status: 429,
      message: 'Rate limit or quota reached. Please wait a moment or check your billing plan in Settings > Secrets.',
    };
  }
  if (lower.includes('403') || lower.includes('permission_denied') || lower.includes('api_key_invalid') || lower.includes('401')) {
    return {
      status: 403,
      message: 'The API key could not be authenticated. Please verify it in Settings > Secrets.',
    };
  }
  if (lower.includes('404') || lower.includes('not_found')) {
    return {
      status: 404,
      message: 'The selected Gemini model is temporarily unavailable for this request.',
    };
  }
  return {
    status: 500,
    message: 'Unable to complete call analysis right now. Please try a shorter recording or retry in a moment.',
  };
}

async function analyzeWithGemini(
  transcriptText: string,
  options: z.infer<typeof OptionsSchema>,
  knownDurationSec: number
): Promise<z.infer<typeof GeminiAnalysisSchema>> {
  const systemInstruction = [
    'You are an expert B2B sales and customer-discovery call coach.',
    'Analyze the provided call transcript accurately and strictly without fabricating facts or quotes.',
    'Every quote in wins and opportunities MUST be copied verbatim (or near-verbatim trimmed) from the transcript.',
    'Classify each speaker accurately as "rep" / "host" (the seller, account executive, founder, or interviewer leading the call) or "prospect" / "participant" (the buyer, customer, or interviewee).',
    'If names are mentioned in the transcript (or provided via hint), label speakers like "Jordan (Rep)" or "Maya (Prospect)". Otherwise use clear labels like "Rep" and "Prospect".',
    'Produce EXACTLY 3 wins and EXACTLY 3 opportunities. Opportunities must include a concrete improved question or phrasing in the "action" field.',
    'Rate turn-by-turn engagement from 0 to 100 based on active responsiveness, specificity, buying signals, emotion, depth of answers, and conversational momentum.',
    'If approximate [MM:SS] timestamps exist in the transcript, preserve and align them cleanly within the provided call duration. Otherwise estimate realistic sequential timestamps spanning 0 to the call duration.',
    'Keep the language of titles, summaries, and coaching aligned with the primary language of the transcript.',
  ].join('\n');

  const prompt = [
    `Call Context Hint: ${options.callContext}`,
    `Expected Speaker Count Hint: ${options.speakerCountHint}`,
    `Rep / Host Name Hint: ${options.repNameHint || 'Not specified'}`,
    `Language Hint: ${options.languageHint}`,
    `Known Audio Duration (seconds): ${knownDurationSec > 0 ? Math.round(knownDurationSec) : 'Unknown — estimate from word count'}`,
    '',
    'TRANSCRIPT:',
    transcriptText,
  ].join('\n');

  const interaction = await ai.interactions.create({
    model: 'gemini-helium',
    system_instruction: systemInstruction,
    input: prompt,
    response_format: {
      type: 'text',
      mime_type: 'application/json',
      schema: CALL_ANALYSIS_JSON_SCHEMA,
    },
    store: false,
  });

  const rawJson = interaction.output_text?.trim();
  if (!rawJson) {
    throw new Error('Model returned an empty analysis payload.');
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(rawJson);
  } catch {
    throw new Error('Model returned malformed JSON during call analysis.');
  }

  const validated = GeminiAnalysisSchema.safeParse(parsedUnknown);
  if (!validated.success) {
    throw new Error('Structured analysis validation failed.');
  }
  return validated.data;
}

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

// Security headers (preserve iframe embedding inside AI Studio preview).
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  next();
});

app.use(express.json({ limit: '512kb' }));

app.get('/api/health', (_req, res) => {
  res.json({ ok: true });
});

app.post('/api/analyze-audio', checkRateLimit, (req, res, next) => {
  upload.single('audio')(req, res, (uploadErr) => {
    if (uploadErr) {
      if (uploadErr instanceof multer.MulterError && uploadErr.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: 'Audio file exceeds the 20 MB limit. Please trim or compress the recording and try again.',
        });
        return;
      }
      res.status(400).json({ error: uploadErr.message || 'Invalid audio upload.' });
      return;
    }
    next();
  });
}, async (req, res) => {
  const file = req.file;
  if (!file || !file.buffer || file.buffer.length === 0) {
    res.status(400).json({ error: 'Please attach an audio recording to analyze.' });
    return;
  }

  const safeName = sanitizeDisplayName(file.originalname);
  const normalizedMime = normalizeAudioMime(file.mimetype || '', safeName);
  if (!normalizedMime) {
    res.status(400).json({ error: 'Unsupported audio MIME type. Upload MP3, WAV, M4A, WebM, OGG, FLAC, or AAC.' });
    return;
  }
  if (!hasValidAudioSignature(file.buffer)) {
    res.status(400).json({ error: 'The uploaded file does not appear to be a valid audio recording.' });
    return;
  }

  let parsedOptions = OptionsSchema.parse({});
  if (typeof req.body?.options === 'string' && req.body.options.length <= 1024) {
    try {
      const candidate = JSON.parse(req.body.options);
      const checked = OptionsSchema.safeParse(candidate);
      if (checked.success) parsedOptions = checked.data;
    } catch {
      // Keep default options if malformed
    }
  }

  const rawDuration = Number(req.body?.durationSec);
  const knownDurationSec = Number.isFinite(rawDuration) && rawDuration > 0 && rawDuration <= 14_400 ? rawDuration : 0;

  try {
    // Convert in-memory buffer to base64 and send to gemini-3.5-transcribe with store: false.
    const base64Audio = file.buffer.toString('base64');
    // Immediately clear reference to raw binary buffer after encoding.
    file.buffer = Buffer.alloc(0);

    const transcribePrompt = [
      'Transcribe this sales or customer-discovery call recording accurately verbatim.',
      'Separate every speaker turn onto its own line with speaker labels (e.g. Speaker 1, Speaker 2, or their actual names if spoken) and approximate [MM:SS] timestamps at the start of each turn.',
      parsedOptions.speakerCountHint !== 'auto'
        ? `Expected number of speakers: ${parsedOptions.speakerCountHint}.`
        : '',
      parsedOptions.languageHint && parsedOptions.languageHint !== 'Auto-detect'
        ? `Primary language hint: ${parsedOptions.languageHint}.`
        : '',
      'Do not summarize or omit filler objections or buying signals—capture the spoken dialogue clearly.',
    ]
      .filter(Boolean)
      .join(' ');

    const transcription = await audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        {
          type: 'audio',
          data: base64Audio,
          mime_type: normalizedMime,
        },
        {
          type: 'text',
          text: transcribePrompt,
        },
      ],
      store: false,
    });

    const transcriptText = transcription.output_text?.trim();
    if (!transcriptText || transcriptText.length < 10) {
      res.status(422).json({
        error: 'No clear speech was detected in this recording. Please try a clearer audio file.',
      });
      return;
    }

    const structured = await analyzeWithGemini(transcriptText, parsedOptions, knownDurationSec);
    const hasTimestamps = /\[\d{1,2}:\d{2}\]/.test(transcriptText);

    const result = buildFinalCallAnalysis(structured, {
      sourceName: safeName,
      sourceType: 'audio',
      knownDurationSec,
      hasTimestampsFromAudio: hasTimestamps,
    });

    res.json(result);
  } catch (err) {
    console.error('[CallLens] Audio analysis error:', err instanceof Error ? err.message : 'unknown');
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

app.post('/api/analyze-transcript', checkRateLimit, async (req, res) => {
  const checked = AnalyzeTranscriptBodySchema.safeParse(req.body);
  if (!checked.success) {
    const firstIssue = checked.error.issues[0]?.message || 'Invalid transcript input.';
    res.status(400).json({ error: firstIssue });
    return;
  }

  const { transcript, sourceName, durationSec, options } = checked.data;
  const parsedOptions = options ?? OptionsSchema.parse({});
  const safeName = sanitizeDisplayName(sourceName || 'pasted-transcript.txt');
  const knownDurationSec = durationSec && durationSec > 0 ? durationSec : 0;

  try {
    const structured = await analyzeWithGemini(transcript, parsedOptions, knownDurationSec);
    const hasTimestamps = /\b\d{1,2}:\d{2}\b/.test(transcript);

    const result = buildFinalCallAnalysis(structured, {
      sourceName: safeName,
      sourceType: 'transcript',
      knownDurationSec,
      hasTimestampsFromAudio: hasTimestamps,
    });

    res.json(result);
  } catch (err) {
    console.error('[CallLens] Transcript analysis error:', err instanceof Error ? err.message : 'unknown');
    const mapped = mapGeminiError(err);
    res.status(mapped.status).json({ error: mapped.message });
  }
});

// Unknown API route safeguard
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

// Global error guard (never leak stack traces)
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  console.error('[CallLens] Unhandled server error:', err instanceof Error ? err.message : 'unknown');
  res.status(500).json({ error: 'Unexpected server error.' });
});

async function startServer() {
  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir, { index: false }));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`CallLens server listening on port ${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start CallLens server:', err instanceof Error ? err.message : 'unknown');
  process.exit(1);
});
