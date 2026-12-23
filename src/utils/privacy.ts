import type { CallAnalysis, CallType, MomentTag } from '../types/call.ts';

const EMAIL_REGEX = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE_REGEX = /(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)|\d{2,4})[\s.-]\d{3,4}[\s.-]\d{3,4}\b/g;
const CARD_LIKE_REGEX = /\b(?:\d[ -]*?){13,19}\b/g;
const SSN_REGEX = /\b\d{3}-\d{2}-\d{4}\b/g;
const URL_TOKEN_REGEX = /\b(?:https?:\/\/[^\s)>"']+)\b/gi;

export function redactSensitiveText(input: string, enabled: boolean): string {
  if (!enabled || !input) return input;
  return input
    .replace(EMAIL_REGEX, '[REDACTED EMAIL]')
    .replace(SSN_REGEX, '[REDACTED ID]')
    .replace(CARD_LIKE_REGEX, '[REDACTED NUMBER]')
    .replace(PHONE_REGEX, '[REDACTED PHONE]')
    .replace(URL_TOKEN_REGEX, '[REDACTED LINK]');
}

export function countSensitiveMatches(analysis: CallAnalysis): number {
  const combined = [
    analysis.executiveSummary,
    ...analysis.transcript.map((s) => s.text),
    ...analysis.wins.map((w) => `${w.quote} ${w.explanation}`),
    ...analysis.opportunities.map((o) => `${o.quote} ${o.explanation}`),
  ].join('\n');

  const emails = combined.match(EMAIL_REGEX)?.length ?? 0;
  const phones = combined.match(PHONE_REGEX)?.length ?? 0;
  const cards = combined.match(CARD_LIKE_REGEX)?.length ?? 0;
  const ssns = combined.match(SSN_REGEX)?.length ?? 0;
  const urls = combined.match(URL_TOKEN_REGEX)?.length ?? 0;
  return emails + phones + cards + ssns + urls;
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) return `${hrs}:${mm}:${ss}`;
  return `${mm}:${ss}`;
}

export function formatCallType(type: CallType): string {
  const labels: Record<CallType, string> = {
    sales_discovery: 'Sales Discovery',
    product_demo: 'Product Demo',
    follow_up: 'Follow-Up',
    closing: 'Closing Call',
    customer_interview: 'Customer Interview',
    account_review: 'Account Review',
    other: 'Call',
  };
  return labels[type] ?? 'Call';
}

export function formatMomentTag(tag: MomentTag): string {
  const labels: Record<MomentTag, string> = {
    none: 'Conversation',
    question: 'Question',
    open_question: 'Open Question',
    objection: 'Objection',
    buying_signal: 'Buying Signal',
    pain_point: 'Pain Point',
    next_step: 'Next Step',
    monologue: 'Long Turn',
  };
  return labels[tag] ?? 'Conversation';
}

export function formatMomentEmoji(tag: MomentTag): string {
  const emojis: Record<MomentTag, string> = {
    none: '',
    question: '❓',
    open_question: '💬',
    objection: '⚠️',
    buying_signal: '✨',
    pain_point: '🔥',
    next_step: '📅',
    monologue: '🗣️',
  };
  return emojis[tag] ?? '';
}

export function sanitizeFilenameSegment(name: string): string {
  const cleaned = name
    .replace(/\.[^/.]+$/, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return cleaned || 'calllens-report';
}

/**
 * Prevents spreadsheet formula injection (CSV/Excel DDE execution) when users
 * open exported transcripts in Excel or Google Sheets.
 */
function safeCsvCell(value: string | number): string {
  const raw = String(value ?? '');
  const trimmed = raw.replace(/\r?\n/g, ' ');
  const neutralized = /^[=+\-@\t\r]/.test(trimmed) ? `'${trimmed}` : trimmed;
  return `"${neutralized.replace(/"/g, '""')}"`;
}

export function buildTranscriptCsv(analysis: CallAnalysis, redact: boolean): string {
  const header = ['Timestamp', 'End', 'Speaker', 'Role', 'Engagement', 'Sentiment', 'Tag', 'Text']
    .map(safeCsvCell)
    .join(',');
  const rows = analysis.transcript.map((seg) =>
    [
      formatTime(seg.startSec),
      formatTime(seg.endSec),
      redactSensitiveText(seg.speakerLabel, redact),
      seg.role,
      seg.engagement,
      seg.sentiment,
      formatMomentTag(seg.momentTag),
      redactSensitiveText(seg.text, redact),
    ]
      .map(safeCsvCell)
      .join(',')
  );
  return [header, ...rows].join('\n');
}

export function buildCoachingMarkdown(analysis: CallAnalysis, redact: boolean): string {
  const r = (s: string) => redactSensitiveText(s, redact);
  const lines: string[] = [
    `# ${r(analysis.callTitle)}`,
    '',
    `- **Call Type:** ${formatCallType(analysis.callType)}`,
    `- **Duration:** ${formatTime(analysis.metrics.durationSec)}`,
    `- **Talk Split:** Rep ${analysis.metrics.repTalkPercent}% / Prospect ${analysis.metrics.prospectTalkPercent}%`,
    `- **Questions Asked:** ${analysis.metrics.questionCount} (${analysis.metrics.openQuestionCount} open-ended)`,
    `- **Longest Uninterrupted Turn:** ${analysis.metrics.longestMonologueSec}s (${r(analysis.metrics.longestMonologueSpeaker)})`,
    `- **Redaction:** ${redact ? 'Sensitive details masked' : 'Original text'}`,
    '',
    '## Executive Summary',
    '',
    r(analysis.executiveSummary),
    '',
    '## 3 Wins',
    '',
  ];

  for (const w of analysis.wins) {
    lines.push(`### ${w.rank}. ${r(w.title)} (${formatTime(w.timestampSec)} · ${w.category})`);
    if (w.quote) lines.push(`> "${r(w.quote)}"`);
    lines.push('', r(w.explanation), '', `**Keep doing:** ${r(w.action)}`, '');
  }

  lines.push('## 3 Opportunities', '');
  for (const o of analysis.opportunities) {
    lines.push(`### ${o.rank}. ${r(o.title)} (${formatTime(o.timestampSec)} · ${o.category})`);
    if (o.quote) lines.push(`> "${r(o.quote)}"`);
    lines.push('', r(o.explanation), '', `**Try next time:** ${r(o.action)}`, '');
  }

  if (analysis.discoveredPainPoints.length > 0) {
    lines.push('## Discovered Pain Points', '');
    for (const p of analysis.discoveredPainPoints) lines.push(`- ${r(p)}`);
    lines.push('');
  }

  if (analysis.agreedNextSteps.length > 0) {
    lines.push('## Agreed Next Steps', '');
    for (const n of analysis.agreedNextSteps) lines.push(`- ${r(n)}`);
    lines.push('');
  }

  lines.push('## Speaker-Labeled Transcript', '');
  for (const seg of analysis.transcript) {
    const tag = seg.momentTag !== 'none' ? ` [${formatMomentTag(seg.momentTag)}]` : '';
    lines.push(`**[${formatTime(seg.startSec)}] ${r(seg.speakerLabel)}${tag}:** ${r(seg.text)}`, '');
  }

  return lines.join('\n');
}

export function triggerSafeDownload(content: string, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener noreferrer';
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
