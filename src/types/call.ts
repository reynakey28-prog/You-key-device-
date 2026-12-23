export type CallType =
  | 'sales_discovery'
  | 'product_demo'
  | 'follow_up'
  | 'closing'
  | 'customer_interview'
  | 'account_review'
  | 'other';

export type SpeakerRole = 'rep' | 'prospect' | 'host' | 'participant';

export type Sentiment = 'positive' | 'neutral' | 'cautious' | 'negative';

export type MomentTag =
  | 'none'
  | 'question'
  | 'open_question'
  | 'objection'
  | 'buying_signal'
  | 'pain_point'
  | 'next_step'
  | 'monologue';

export interface SpeakerProfile {
  id: string;
  label: string;
  role: SpeakerRole;
  talkTimeSec: number;
  talkPercent: number;
  wordCount: number;
  turnCount: number;
  questionCount: number;
}

export interface TranscriptSegment {
  id: string;
  speakerId: string;
  speakerLabel: string;
  role: SpeakerRole;
  startSec: number;
  endSec: number;
  text: string;
  engagement: number;
  sentiment: Sentiment;
  momentTag: MomentTag;
}

export interface TimelineBucket {
  index: number;
  startSec: number;
  endSec: number;
  label: string;
  engagement: number;
  repShare: number;
  prospectShare: number;
  dominantTag: MomentTag;
  highlightNote: string;
}

export interface CoachingPoint {
  rank: 1 | 2 | 3;
  title: string;
  category: string;
  timestampSec: number;
  quote: string;
  explanation: string;
  action: string;
}

export interface CallMetrics {
  durationSec: number;
  totalWords: number;
  totalTurns: number;
  repTalkPercent: number;
  prospectTalkPercent: number;
  questionCount: number;
  openQuestionCount: number;
  longestMonologueSec: number;
  longestMonologueSpeaker: string;
  speakerSwitchCount: number;
  avgEngagement: number;
  objectionCount: number;
  buyingSignalCount: number;
  painPointCount: number;
  nextStepCount: number;
}

export interface CallAnalysis {
  id: string;
  createdAt: string;
  sourceName: string;
  sourceType: 'audio' | 'transcript';
  callType: CallType;
  callTitle: string;
  executiveSummary: string;
  discoveredPainPoints: string[];
  agreedNextSteps: string[];
  openRisks: string[];
  speakers: SpeakerProfile[];
  transcript: TranscriptSegment[];
  timeline: TimelineBucket[];
  wins: CoachingPoint[];
  opportunities: CoachingPoint[];
  metrics: CallMetrics;
  hasTimestampsFromAudio: boolean;
  privacyNote: string;
}

export interface AnalyzeOptions {
  callContext: 'auto' | CallType;
  speakerCountHint: 'auto' | '2' | '3' | '4+';
  languageHint: string;
  repNameHint: string;
}
