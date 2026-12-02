import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';
import { Choice } from '../../contest-structure/schemas/contest-structure.schema';

export type ContestDoc = Contest & Document;

export type TimerStatus = 'idle' | 'running' | 'paused' | 'ended';
export type StageOverlayMode = 'none' | 'standby' | 'blackout';
export type Round3ScoreMode = 'separate' | 'cumulative';

export type ContestStateName =
  | 'waiting'
  | 'question'
  | 'show-answer'
  | 'grading'
  | 'assign-question'
  | 'score-board'
  | 'final-result';

@Schema({ _id: false })
export class TeamAnswer {
  @Prop({ type: String })
  teamName: string;

  @Prop({ type: String })
  answerLabel: string;

  @Prop({ type: Boolean })
  isCorrect: boolean;

  @Prop({ type: Number })
  submittedAt?: number;

  @Prop({ type: Number })
  elapsedMs?: number;

  @Prop({ type: Number, default: 0 })
  pointsAwarded?: number;
}

@Schema({ _id: false })
export class QuestionProgress {
  @Prop({ required: true })
  question: string;

  @Prop({ type: Array, default: [] })
  choices: Choice[];

  @Prop({ default: '' })
  correctAnswer: string;

  @Prop({ default: 30 })
  time: number;

  @Prop({ type: Number })
  startedDate?: number;

  @Prop({ type: Array, default: [] })
  teamAnswers: TeamAnswer[];

  @Prop({ type: String, default: '' })
  image?: string;

  @Prop({ type: String, default: '' })
  explanation?: string;
}

@Schema({ _id: false })
export class RoundProgress {
  @Prop({ type: Array, default: [] })
  questions: QuestionProgress[];

  @Prop({ type: Number, default: -1 })
  currentQuestion: number;

  @Prop({ type: Number, default: null })
  activeStarIndex?: number | null;

  @Prop({ type: Array, default: [] })
  completedStars?: number[];

  @Prop({ type: Boolean, default: false })
  showAnswerOnStage?: boolean;
}

@Schema({ _id: false })
export class Team {
  @Prop({ type: String })
  name: string;

  @Prop({ type: String })
  password: string;

  @Prop({ type: String, default: '#2f846f' })
  color: string;

  @Prop({ type: Number, default: 0 })
  totalScore: number;

  @Prop({ type: Number, default: 0 })
  round1Score?: number;

  @Prop({ type: Number, default: 0 })
  round2Score?: number;

  @Prop({ type: Number, default: 0 })
  round3Score?: number;

  @Prop({ type: Number, default: 0 })
  bonusScore?: number;

  @Prop({ type: Object, default: {} })
  round1Scores?: Record<string, number>;

  @Prop({ type: Object, default: {} })
  round3Scores?: Record<string, number>;

  @Prop({ type: Boolean, default: true })
  hasStructuredScores?: boolean;

  @Prop({ type: Number, default: null })
  assignedRound2Question?: number | null;

  @Prop({ type: Boolean, default: false })
  isRound3Finalist?: boolean;
}

export interface TimerState {
  status: TimerStatus;
  duration: number;
  remainingMs: number;
  endsAt: number | null;
}

export interface ContestSettings {
  autoStartTimer: boolean;
  autoRevealOnTimeout: boolean;
  round3ScoreMode: Round3ScoreMode;
  stageOverlay: StageOverlayMode;
  reviewMode: boolean;
}

export const DEFAULT_TIMER: TimerState = {
  status: 'idle',
  duration: 30,
  remainingMs: 30000,
  endsAt: null,
};

export const DEFAULT_SETTINGS: ContestSettings = {
  autoStartTimer: true,
  autoRevealOnTimeout: true,
  round3ScoreMode: 'separate',
  stageOverlay: 'none',
  reviewMode: false,
};

@Schema({
  collection: 'contest',
  timestamps: {
    createdAt: 'createdDate',
    updatedAt: 'updatedDate',
  },
  toJSON: {
    transform(_, ret) {
      delete ret.__v;
    },
  },
})
export class Contest {
  @Prop()
  id: string;

  @Prop({ type: String })
  name: string;

  @Prop({ type: Number, default: 1 })
  currentRound: number;

  @Prop({ type: String, default: 'waiting' })
  currentState: string;

  @Prop({ type: Object })
  round1: RoundProgress;

  @Prop({ type: Object })
  round2: RoundProgress;

  @Prop({ type: Object })
  round3: RoundProgress;

  @Prop({ type: Boolean, default: false })
  isStarted: boolean;

  @Prop({ type: Array, default: [] })
  teams: Team[];

  @Prop({ type: Object, default: () => ({ ...DEFAULT_TIMER }) })
  timer: TimerState;

  @Prop({ type: Object, default: () => ({ ...DEFAULT_SETTINGS }) })
  settings: ContestSettings;
}

export const ContestSchema = SchemaFactory.createForClass(Contest);
