import {
  BadRequestException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import {
  Contest,
  ContestDoc,
  ContestSettings,
  DEFAULT_SETTINGS,
  DEFAULT_TIMER,
  QuestionProgress,
  RoundProgress,
  Team,
  TimerState,
} from './schemas/contest.schema';
import { Model } from 'mongoose';
import { ContestStructureService } from '../contest-structure/contest-structure.service';

export type SoundCue =
  | 'question-reveal'
  | 'answer-reveal'
  | 'time-up'
  | 'scoreboard'
  | 'star-open'
  | 'victory'
  | 'correct'
  | 'wrong'
  | 'drumroll'
  | 'applause';

export interface ContestStep {
  isStarted: boolean;
  round: number;
  questionIndex: number;
  state: string;
}

type BroadcasterFn = (contestId: string, event: string, payload: any) => void;

const DEFAULT_TEAM_COLORS = [
  '#2f846f',
  '#1976d2',
  '#e65100',
  '#7b1fa2',
  '#c62828',
  '#00838f',
];

@Injectable()
export class ContestService implements OnModuleDestroy {
  private broadcaster: BroadcasterFn | null = null;
  private activeTimers = new Map<string, NodeJS.Timeout>();

  constructor(
    private readonly contestStructureService: ContestStructureService,
    @InjectModel(Contest.name)
    private readonly contestModel: Model<ContestDoc>,
  ) {}

  onModuleDestroy() {
    this.activeTimers.forEach((timeout) => clearTimeout(timeout));
    this.activeTimers.clear();
  }

  public setBroadcaster(fn: BroadcasterFn) {
    this.broadcaster = fn;
  }

  private broadcast(
    contestId: string,
    contest: any,
    cue?: SoundCue,
    emitLegacyNextStep = true,
  ) {
    if (!this.broadcaster) return;
    const serverNow = Date.now();
    this.broadcaster(contestId, 'contest-updated', {
      contest,
      serverNow,
      cue: cue || null,
    });
    if (emitLegacyNextStep) {
      this.broadcaster(contestId, 'next-step', { contestId });
    }
  }

  private clearScheduledTimer(contestId: string) {
    const existing = this.activeTimers.get(contestId);
    if (existing) {
      clearTimeout(existing);
      this.activeTimers.delete(contestId);
    }
  }

  private scheduleTimerExpiration(contestId: string, endsAt: number) {
    this.clearScheduledTimer(contestId);
    const delayMs = Math.max(0, endsAt - Date.now()) + 120;
    const handle = setTimeout(() => {
      this.activeTimers.delete(contestId);
      this.handleTimerExpired(contestId, endsAt).catch((err) => {
        console.error('Error handling timer expiration:', err);
      });
    }, delayMs);
    this.activeTimers.set(contestId, handle);
  }

  public async handleTimerExpired(contestId: string, expectedEndsAt: number) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) return;

    // Check raw persisted timer BEFORE normalizeContest marks expired timers as 'ended'
    if (
      doc.timer?.status !== 'running' ||
      doc.timer?.endsAt !== expectedEndsAt
    ) {
      return;
    }

    const contest = this.normalizeContest(doc);

    contest.timer = {
      status: 'ended',
      duration: contest.timer.duration,
      remainingMs: 0,
      endsAt: null,
    };

    if (
      contest.isStarted &&
      contest.currentRound === 1 &&
      contest.currentState === 'question' &&
      !contest.settings.reviewMode &&
      contest.settings.autoRevealOnTimeout
    ) {
      this.scoreRound1Question(contest, contest.round1.currentQuestion);
      contest.currentState = 'show-answer';
    }

    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, 'time-up');
  }

  private normalizeRound(round?: any, defaultTime = 30): RoundProgress {
    const questions: QuestionProgress[] = (round?.questions || []).map(
      (q: any) => ({
        question: q.question || '',
        choices: Array.isArray(q.choices) ? q.choices : [],
        correctAnswer:
          q.correctAnswer || (q.choices?.[0]?.label === '' ? q.choices[0].text : '') || '',
        time: typeof q.time === 'number' && q.time > 0 ? q.time : defaultTime,
        startedDate: q.startedDate,
        teamAnswers: Array.isArray(q.teamAnswers) ? q.teamAnswers : [],
        image: q.image || '',
        explanation: q.explanation || '',
      }),
    );

    return {
      questions,
      currentQuestion:
        typeof round?.currentQuestion === 'number' ? round.currentQuestion : -1,
      activeStarIndex:
        typeof round?.activeStarIndex === 'number'
          ? round.activeStarIndex
          : null,
      completedStars: Array.isArray(round?.completedStars)
        ? round.completedStars
        : [],
      showAnswerOnStage: Boolean(round?.showAnswerOnStage),
    };
  }

  private normalizeTeam(team: any, index: number): Team {
    const hasStructured =
      team.hasStructuredScores !== undefined
        ? Boolean(team.hasStructuredScores)
        : Boolean(
            team.round1Scores ||
              team.round3Scores ||
              team.round1Score !== undefined ||
              team.round2Score !== undefined ||
              team.round3Score !== undefined,
          );

    const round1Scores: Record<string, number> =
      team.round1Scores && typeof team.round1Scores === 'object'
        ? { ...team.round1Scores }
        : {};
    const round3Scores: Record<string, number> =
      team.round3Scores && typeof team.round3Scores === 'object'
        ? { ...team.round3Scores }
        : {};

    const round1Score = Object.values(round1Scores).reduce(
      (sum, val) => sum + (Number(val) || 0),
      0,
    );
    const round2Score = Number(team.round2Score || 0);
    const round3Score = Object.values(round3Scores).reduce(
      (sum, val) => sum + (Number(val) || 0),
      0,
    );
    const bonusScore = Number(team.bonusScore || 0);

    const totalScore = hasStructured
      ? round1Score + round2Score + round3Score + bonusScore
      : Number(team.totalScore || 0);

    return {
      name: team.name || `Đội ${index + 1}`,
      password: team.password || '',
      color:
        team.color || DEFAULT_TEAM_COLORS[index % DEFAULT_TEAM_COLORS.length],
      totalScore,
      round1Score,
      round2Score,
      round3Score,
      bonusScore,
      round1Scores,
      round3Scores,
      hasStructuredScores: hasStructured,
      assignedRound2Question:
        team.assignedRound2Question !== undefined &&
        team.assignedRound2Question !== null
          ? Number(team.assignedRound2Question)
          : null,
      isRound3Finalist: Boolean(team.isRound3Finalist),
    };
  }

  public normalizeContest(doc: any): any {
    if (!doc) return null;
    const plain = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };

    const settings: ContestSettings = {
      ...DEFAULT_SETTINGS,
      ...(plain.settings || {}),
    };

    const timer: TimerState = {
      ...DEFAULT_TIMER,
      ...(plain.timer || {}),
    };

    // If a persisted running timer already expired while server was down, mark ended
    if (
      timer.status === 'running' &&
      timer.endsAt &&
      timer.endsAt <= Date.now()
    ) {
      timer.status = 'ended';
      timer.remainingMs = 0;
      timer.endsAt = null;
    }

    const round1 = this.normalizeRound(plain.round1, 30);
    const round2 = this.normalizeRound(plain.round2, 60);
    const round3 = this.normalizeRound(plain.round3, 15);
    const teams = (plain.teams || []).map((t: any, idx: number) =>
      this.normalizeTeam(t, idx),
    );

    const isStarted = Boolean(plain.isStarted);
    const currentState = isStarted
      ? plain.currentState || 'question'
      : 'waiting';

    return {
      ...plain,
      _id: String(plain._id),
      isStarted,
      currentRound: plain.currentRound || 1,
      currentState,
      round1,
      round2,
      round3,
      teams,
      timer,
      settings,
      serverNow: Date.now(),
    };
  }

  private recomputeTeamTotals(contest: any) {
    contest.teams = (contest.teams || []).map((team: Team) => {
      const round1Scores = team.round1Scores || {};
      const round3Scores = team.round3Scores || {};
      const round1Score = Object.values(round1Scores).reduce(
        (sum, v) => sum + (Number(v) || 0),
        0,
      );
      const round2Score = Number(team.round2Score || 0);
      const round3Score = Object.values(round3Scores).reduce(
        (sum, v) => sum + (Number(v) || 0),
        0,
      );
      const bonusScore = Number(team.bonusScore || 0);

      const useStructured = team.hasStructuredScores !== false;
      return {
        ...team,
        round1Scores,
        round3Scores,
        round1Score,
        round2Score,
        round3Score,
        bonusScore,
        totalScore: useStructured
          ? round1Score + round2Score + round3Score + bonusScore
          : Number(team.totalScore || 0),
      };
    });
  }

  private scoreRound1Question(contest: any, questionIndex: number) {
    const question = contest.round1?.questions?.[questionIndex];
    if (!question) return;

    const answers = Array.isArray(question.teamAnswers)
      ? question.teamAnswers
      : [];

    const correctAnswers = answers
      .map((ans, originalIdx) => ({ ans, originalIdx }))
      .filter(({ ans }) => ans.isCorrect)
      .sort((a, b) => {
        const ta = a.ans.submittedAt ?? a.originalIdx;
        const tb = b.ans.submittedAt ?? b.originalIdx;
        return ta - tb;
      });

    const pointsByTeam = new Map<string, number>();
    correctAnswers.forEach(({ ans }, rankIdx) => {
      let score = 5;
      if (rankIdx === 0) score = 20;
      else if (rankIdx === 1) score = 15;
      else if (rankIdx === 2) score = 10;
      pointsByTeam.set(ans.teamName, score);
    });

    question.teamAnswers = answers.map((ans) => ({
      ...ans,
      pointsAwarded: ans.isCorrect ? pointsByTeam.get(ans.teamName) || 0 : 0,
    }));

    const key = String(questionIndex);
    contest.teams = (contest.teams || []).map((team: Team) => {
      const nextRound1Scores = { ...(team.round1Scores || {}) };
      nextRound1Scores[key] = pointsByTeam.get(team.name) || 0;
      return {
        ...team,
        hasStructuredScores: true,
        round1Scores: nextRound1Scores,
      };
    });

    this.recomputeTeamTotals(contest);
  }

  private ensureRound3Finalists(contest: any) {
    const teams: Team[] = contest.teams || [];
    if (teams.length === 0) return;

    const currentFinalists = teams.filter((t) => t.isRound3Finalist);
    if (currentFinalists.length >= Math.min(2, teams.length)) {
      return;
    }

    const sortedNames = [...teams]
      .sort((a, b) => {
        const scoreA = (a.round1Score || 0) + (a.round2Score || 0) + (a.bonusScore || 0);
        const scoreB = (b.round1Score || 0) + (b.round2Score || 0) + (b.bonusScore || 0);
        if (scoreB !== scoreA) return scoreB - scoreA;
        return (b.totalScore || 0) - (a.totalScore || 0);
      })
      .slice(0, Math.min(2, teams.length))
      .map((t) => t.name);

    const finalistSet = new Set(sortedNames);
    contest.teams = teams.map((t) => ({
      ...t,
      isRound3Finalist: finalistSet.has(t.name),
    }));
  }

  public buildStepSequence(contest: any): ContestStep[] {
    const steps: ContestStep[] = [
      { isStarted: false, round: 1, questionIndex: -1, state: 'waiting' },
    ];

    const r1Len = contest.round1?.questions?.length || 0;
    for (let i = 0; i < r1Len; i++) {
      steps.push({ isStarted: true, round: 1, questionIndex: i, state: 'question' });
      steps.push({ isStarted: true, round: 1, questionIndex: i, state: 'show-answer' });
      steps.push({ isStarted: true, round: 1, questionIndex: i, state: 'score-board' });
    }

    const r2Len = contest.round2?.questions?.length || 0;
    if (r2Len > 0) {
      steps.push({
        isStarted: true,
        round: 2,
        questionIndex: -1,
        state: 'assign-question',
      });
      steps.push({
        isStarted: true,
        round: 2,
        questionIndex: -1,
        state: 'question',
      });
      steps.push({
        isStarted: true,
        round: 2,
        questionIndex: -1,
        state: 'score-board',
      });
    }

    const r3Len = contest.round3?.questions?.length || 0;
    for (let j = 0; j < r3Len; j++) {
      // Exact flow requested by BTC:
      // 1. Chiếu câu hỏi -> 2. Chiếu câu trả lời -> 3. Nhập điểm -> 4. Chiếu BXH (2 đội)
      steps.push({ isStarted: true, round: 3, questionIndex: j, state: 'question' });
      steps.push({ isStarted: true, round: 3, questionIndex: j, state: 'show-answer' });
      steps.push({ isStarted: true, round: 3, questionIndex: j, state: 'grading' });
      steps.push({ isStarted: true, round: 3, questionIndex: j, state: 'score-board' });
    }

    steps.push({
      isStarted: true,
      round: 4,
      questionIndex: -1,
      state: 'final-result',
    });

    return steps;
  }

  private findCurrentStepIndex(steps: ContestStep[], contest: any): number {
    if (!contest.isStarted || contest.currentState === 'waiting') {
      return 0;
    }

    if (contest.currentState === 'final-result' || contest.currentRound === 4) {
      return steps.length - 1;
    }

    const currentQ =
      contest.currentRound === 1
        ? contest.round1.currentQuestion
        : contest.currentRound === 3
          ? contest.round3.currentQuestion
          : -1;

    const exactIdx = steps.findIndex(
      (s) =>
        s.isStarted &&
        s.round === contest.currentRound &&
        s.state === contest.currentState &&
        (s.round === 2 || s.questionIndex === currentQ),
    );
    if (exactIdx !== -1) return exactIdx;

    // Fallback for legacy state
    const roundFallback = steps.findIndex(
      (s) => s.isStarted && s.round === contest.currentRound,
    );
    return roundFallback !== -1 ? roundFallback : 0;
  }

  private async persistContest(contestId: string, contest: any) {
    const payload = {
      name: contest.name,
      isStarted: contest.isStarted,
      currentRound: contest.currentRound,
      currentState: contest.currentState,
      round1: contest.round1,
      round2: contest.round2,
      round3: contest.round3,
      teams: contest.teams,
      timer: contest.timer,
      settings: contest.settings,
    };

    const updated = await this.contestModel
      .findByIdAndUpdate(contestId, { $set: payload }, { new: true })
      .lean();

    if (!updated) {
      throw new NotFoundException('Contest not found');
    }

    return this.normalizeContest(updated);
  }

  private applyStepTransition(
    contestId: string,
    contest: any,
    target: ContestStep,
    options: { isBackward?: boolean; explicitReviewMode?: boolean } = {},
  ): SoundCue | undefined {
    this.clearScheduledTimer(contestId);

    const prevRound = contest.currentRound;
    const prevState = contest.currentState;
    const prevR1Q = contest.round1.currentQuestion;

    // If leaving Round 1 question -> show-answer/score-board, deterministically compute scores
    // Also ensure any unscored Round 1 question with answers gets scored once when entering show-answer
    if (
      target.round === 1 &&
      (target.state === 'show-answer' || target.state === 'score-board') &&
      target.questionIndex >= 0
    ) {
      const qKey = String(target.questionIndex);
      const q = contest.round1.questions[target.questionIndex];
      const alreadyScored = (contest.teams || []).some(
        (t: Team) => t.round1Scores?.[qKey] !== undefined,
      );
      if (
        (!contest.settings.reviewMode &&
          prevRound === 1 &&
          prevState === 'question' &&
          target.questionIndex === prevR1Q) ||
        (!alreadyScored && (q?.teamAnswers?.length || 0) > 0)
      ) {
        this.scoreRound1Question(contest, target.questionIndex);
      }
    }

    contest.isStarted = target.isStarted;
    contest.currentRound = target.round;
    contest.currentState = target.state;

    let cue: SoundCue | undefined;

    if (!target.isStarted || target.state === 'waiting') {
      contest.settings.reviewMode = false;
      contest.timer = { ...DEFAULT_TIMER };
      return undefined;
    }

    if (target.round === 1) {
      contest.round1.currentQuestion = target.questionIndex;
      const q = contest.round1.questions[target.questionIndex];
      const duration = q?.time || 30;

      if (target.state === 'question') {
        const alreadyAnswered = (q?.teamAnswers?.length || 0) > 0;
        const enterReview =
          options.explicitReviewMode !== undefined
            ? options.explicitReviewMode
            : Boolean(options.isBackward || alreadyAnswered);

        contest.settings.reviewMode = enterReview;

        if (enterReview) {
          contest.timer = {
            status: 'ended',
            duration,
            remainingMs: 0,
            endsAt: null,
          };
        } else if (contest.settings.autoStartTimer) {
          const now = Date.now();
          const endsAt = now + duration * 1000;
          if (q) q.startedDate = now;
          contest.timer = {
            status: 'running',
            duration,
            remainingMs: duration * 1000,
            endsAt,
          };
          this.scheduleTimerExpiration(contestId, endsAt);
        } else {
          contest.timer = {
            status: 'idle',
            duration,
            remainingMs: duration * 1000,
            endsAt: null,
          };
        }
        cue = 'question-reveal';
      } else if (target.state === 'show-answer') {
        contest.settings.reviewMode = Boolean(options.isBackward);
        contest.timer = {
          status: 'ended',
          duration,
          remainingMs: 0,
          endsAt: null,
        };
        cue = 'answer-reveal';
      } else if (target.state === 'score-board') {
        contest.settings.reviewMode = false;
        contest.timer = {
          status: 'ended',
          duration,
          remainingMs: 0,
          endsAt: null,
        };
        cue = 'scoreboard';
      }
    } else if (target.round === 2) {
      contest.settings.reviewMode = false;
      const defaultDur = 60;
      contest.timer = {
        status: 'idle',
        duration: defaultDur,
        remainingMs: defaultDur * 1000,
        endsAt: null,
      };
      if (target.state === 'question' && prevState === 'assign-question') {
        contest.round2.activeStarIndex = null;
        contest.round2.showAnswerOnStage = false;
      }
      if (target.state === 'score-board') {
        contest.round2.activeStarIndex = null;
        cue = 'scoreboard';
      } else if (target.state === 'question') {
        cue = 'question-reveal';
      }
    } else if (target.round === 3) {
      this.ensureRound3Finalists(contest);
      contest.round3.currentQuestion = target.questionIndex;
      const q = contest.round3.questions[target.questionIndex];
      const duration = q?.time || 15;

      if (target.state === 'question') {
        contest.settings.reviewMode = Boolean(options.explicitReviewMode);
        contest.timer = {
          status: 'idle',
          duration,
          remainingMs: duration * 1000,
          endsAt: null,
        };
        cue = 'question-reveal';
      } else if (target.state === 'show-answer') {
        contest.settings.reviewMode = false;
        contest.timer = {
          status: 'ended',
          duration,
          remainingMs: 0,
          endsAt: null,
        };
        cue = 'answer-reveal';
      } else if (target.state === 'grading') {
        contest.settings.reviewMode = false;
        contest.timer = {
          status: 'ended',
          duration,
          remainingMs: 0,
          endsAt: null,
        };
      } else if (target.state === 'score-board') {
        contest.settings.reviewMode = false;
        contest.timer = {
          status: 'ended',
          duration,
          remainingMs: 0,
          endsAt: null,
        };
        cue = 'scoreboard';
      }
    } else if (target.round === 4 || target.state === 'final-result') {
      contest.settings.reviewMode = false;
      contest.timer = {
        status: 'ended',
        duration: 0,
        remainingMs: 0,
        endsAt: null,
      };
      cue = 'victory';
    }

    return cue;
  }

  // ==================== CRUD & LIFECYCLE ====================

  public async adminGetAllContest() {
    const docs = await this.contestModel
      .find()
      .sort({ createdDate: -1 })
      .lean();
    return docs.map((d) => this.normalizeContest(d));
  }

  public async adminCreateContest(
    contestStructureId: string,
    contestName: string,
  ) {
    const contestStructure =
      await this.contestStructureService.findById(contestStructureId);

    const mapQuestions = (questions: any[] = [], defaultTime: number) =>
      questions.map((item) => ({
        question: item.question || '',
        image: item.image || '',
        choices: item.choices || [],
        correctAnswer:
          item.correctAnswer ||
          (item.choices?.[0]?.label === '' ? item.choices[0].text : '') ||
          '',
        time:
          typeof item.time === 'number' && item.time > 0
            ? item.time
            : defaultTime,
        teamAnswers: [],
        explanation: item.explanation || '',
      }));

    const created = await this.contestModel.create({
      name: contestName || contestStructure.name,
      isStarted: false,
      currentRound: 1,
      currentState: 'waiting',
      round1: {
        questions: mapQuestions(contestStructure.round1?.questions, 30),
        currentQuestion: -1,
      },
      round2: {
        questions: mapQuestions(contestStructure.round2?.questions, 60),
        currentQuestion: -1,
        activeStarIndex: null,
        completedStars: [],
        showAnswerOnStage: false,
      },
      round3: {
        questions: mapQuestions(contestStructure.round3?.questions, 15),
        currentQuestion: -1,
      },
      teams: [],
      timer: { ...DEFAULT_TIMER },
      settings: { ...DEFAULT_SETTINGS },
    });

    return this.normalizeContest(created);
  }

  public async adminGetContestById(id: string) {
    const doc = await this.contestModel.findById(id).lean();
    if (!doc) {
      throw new NotFoundException('Contest not found');
    }
    return this.normalizeContest(doc);
  }

  public async adminDeleteContest(id: string) {
    this.clearScheduledTimer(id);
    const deleted = await this.contestModel.findByIdAndDelete(id).lean();
    if (!deleted) {
      throw new NotFoundException('Contest not found');
    }
    return { deleted: true, _id: id };
  }

  public async adminCloneContest(
    id: string,
    options: { name?: string; keepTeams?: boolean } = {},
  ) {
    const sourceDoc = await this.contestModel.findById(id).lean();
    if (!sourceDoc) {
      throw new NotFoundException('Contest not found');
    }
    const source = this.normalizeContest(sourceDoc);
    const keepTeams = options.keepTeams !== false;

    const resetQuestions = (questions: QuestionProgress[]) =>
      questions.map((q) => ({
        ...q,
        startedDate: undefined,
        teamAnswers: [],
      }));

    const clonedTeams: Team[] = keepTeams
      ? source.teams.map((t: Team) => ({
          name: t.name,
          password: t.password,
          color: t.color,
          totalScore: 0,
          round1Score: 0,
          round2Score: 0,
          round3Score: 0,
          bonusScore: 0,
          round1Scores: {},
          round3Scores: {},
          hasStructuredScores: true,
          assignedRound2Question: null,
          isRound3Finalist: false,
        }))
      : [];

    const created = await this.contestModel.create({
      name: options.name?.trim() || `${source.name} (Bản sao)`,
      isStarted: false,
      currentRound: 1,
      currentState: 'waiting',
      round1: {
        questions: resetQuestions(source.round1.questions),
        currentQuestion: -1,
      },
      round2: {
        questions: resetQuestions(source.round2.questions),
        currentQuestion: -1,
        activeStarIndex: null,
        completedStars: [],
        showAnswerOnStage: false,
      },
      round3: {
        questions: resetQuestions(source.round3.questions),
        currentQuestion: -1,
      },
      teams: clonedTeams,
      timer: { ...DEFAULT_TIMER },
      settings: {
        ...source.settings,
        stageOverlay: 'none',
        reviewMode: false,
      },
    });

    return this.normalizeContest(created);
  }

  public async adminUpdateContestTeams(contestId: string, incomingTeams: any[]) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) {
      throw new NotFoundException('Contest not found');
    }
    const contest = this.normalizeContest(doc);
    const existingByName = new Map<string, Team>(
      contest.teams.map((t: Team) => [t.name, t]),
    );

    contest.teams = (incomingTeams || []).map((t: any, idx: number) => {
      const prev = existingByName.get(t.name);
      const merged: Team = {
        name: t.name?.trim() || prev?.name || `Đội ${idx + 1}`,
        password: t.password !== undefined ? t.password : prev?.password || '',
        color:
          t.color ||
          prev?.color ||
          DEFAULT_TEAM_COLORS[idx % DEFAULT_TEAM_COLORS.length],
        round1Scores: t.round1Scores ?? prev?.round1Scores ?? {},
        round3Scores: t.round3Scores ?? prev?.round3Scores ?? {},
        round1Score: t.round1Score ?? prev?.round1Score ?? 0,
        round2Score: t.round2Score ?? prev?.round2Score ?? 0,
        round3Score: t.round3Score ?? prev?.round3Score ?? 0,
        bonusScore: t.bonusScore ?? prev?.bonusScore ?? 0,
        totalScore:
          t.totalScore !== undefined ? Number(t.totalScore) : prev?.totalScore ?? 0,
        hasStructuredScores:
          t.hasStructuredScores !== undefined
            ? t.hasStructuredScores
            : prev?.hasStructuredScores ?? true,
        assignedRound2Question:
          t.assignedRound2Question !== undefined
            ? t.assignedRound2Question
            : prev?.assignedRound2Question ?? null,
        isRound3Finalist:
          t.isRound3Finalist !== undefined
            ? Boolean(t.isRound3Finalist)
            : prev?.isRound3Finalist ?? false,
      };
      return merged;
    });

    this.recomputeTeamTotals(contest);
    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved);
    return saved;
  }

  public async adminStartContest(contestId: string) {
    return this.handleNext(contestId);
  }

  // ==================== AUTH (UNCHANGED MODEL) ====================

  public async login(payload: {
    contestId: string;
    teamName: string;
    password: string;
  }) {
    const { teamName, password, contestId } = payload;

    const contest = await this.contestModel.findById(contestId).lean();
    if (!contest) {
      return null;
    }

    // viewer special case (kept identical to existing auth model)
    if (teamName === 'viewer') {
      return {
        username: 'viewer',
        role: 'viewer',
        contestId: String(contest._id),
        contestName: contest.name,
      };
    }

    const teams = contest.teams || [];
    const matchedTeam = teams.find(
      (team: any) => team.name === teamName && team.password === password,
    );

    if (!matchedTeam) {
      return null;
    }

    return {
      username: matchedTeam.name,
      role: 'contestant',
      contestId: String(contest._id),
      contestName: contest.name,
      teamColor: matchedTeam.color || '#2f846f',
    };
  }

  // ==================== NAVIGATION (BI-DIRECTIONAL & RANDOM ACCESS) ====================

  public async handleNext(contestId: string) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    const steps = this.buildStepSequence(contest);
    const currentIdx = this.findCurrentStepIndex(steps, contest);
    const nextIdx = Math.min(steps.length - 1, currentIdx + 1);

    if (nextIdx === currentIdx) {
      return contest;
    }

    const cue = this.applyStepTransition(contestId, contest, steps[nextIdx], {
      isBackward: false,
    });
    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, cue);
    return saved;
  }

  public async handlePrev(contestId: string) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    const steps = this.buildStepSequence(contest);
    const currentIdx = this.findCurrentStepIndex(steps, contest);
    const prevIdx = Math.max(0, currentIdx - 1);

    if (prevIdx === currentIdx) {
      return contest;
    }

    const cue = this.applyStepTransition(contestId, contest, steps[prevIdx], {
      isBackward: true,
    });
    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, cue);
    return saved;
  }

  public async handleJump(
    contestId: string,
    target: {
      round: number;
      questionIndex?: number;
      state?: string;
      reviewMode?: boolean;
    },
  ) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    const steps = this.buildStepSequence(contest);
    let matchedStep: ContestStep | undefined;

    if (target.state === 'waiting') {
      matchedStep = steps[0];
    } else if (target.state === 'final-result' || target.round === 4) {
      matchedStep = steps[steps.length - 1];
    } else {
      matchedStep = steps.find(
        (s) =>
          s.isStarted &&
          s.round === target.round &&
          (target.state ? s.state === target.state : true) &&
          (target.round === 2 ||
            target.questionIndex === undefined ||
            s.questionIndex === target.questionIndex),
      );
    }

    if (!matchedStep) {
      throw new BadRequestException('Invalid navigation target step');
    }

    const cue = this.applyStepTransition(contestId, contest, matchedStep, {
      isBackward: false,
      explicitReviewMode: target.reviewMode,
    });
    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, cue);
    return saved;
  }

  // ==================== RESET / REPLAY (REUSABILITY) ====================

  public async resetContest(
    contestId: string,
    payload: { scope: 'all' | 'round' | 'question'; round?: number; questionIndex?: number },
  ) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    this.clearScheduledTimer(contestId);

    if (payload.scope === 'all') {
      contest.isStarted = false;
      contest.currentRound = 1;
      contest.currentState = 'waiting';
      contest.settings.reviewMode = false;
      contest.settings.stageOverlay = 'none';
      contest.timer = { ...DEFAULT_TIMER };

      contest.round1.currentQuestion = -1;
      contest.round1.questions = contest.round1.questions.map(
        (q: QuestionProgress) => ({
          ...q,
          startedDate: undefined,
          teamAnswers: [],
        }),
      );

      contest.round2.currentQuestion = -1;
      contest.round2.activeStarIndex = null;
      contest.round2.completedStars = [];
      contest.round2.showAnswerOnStage = false;

      contest.round3.currentQuestion = -1;

      contest.teams = contest.teams.map((t: Team) => ({
        ...t,
        totalScore: 0,
        round1Score: 0,
        round2Score: 0,
        round3Score: 0,
        bonusScore: 0,
        round1Scores: {},
        round3Scores: {},
        hasStructuredScores: true,
        assignedRound2Question: null,
        isRound3Finalist: false,
      }));
    } else if (payload.scope === 'round') {
      const targetRound = payload.round ?? contest.currentRound;
      if (targetRound === 1) {
        contest.round1.questions = contest.round1.questions.map(
          (q: QuestionProgress) => ({
            ...q,
            startedDate: undefined,
            teamAnswers: [],
          }),
        );
        contest.teams = contest.teams.map((t: Team) => ({
          ...t,
          hasStructuredScores: true,
          round1Scores: {},
          round1Score: 0,
        }));
        this.recomputeTeamTotals(contest);
        if (contest.round1.questions.length > 0) {
          this.applyStepTransition(
            contestId,
            contest,
            { isStarted: true, round: 1, questionIndex: 0, state: 'question' },
            { explicitReviewMode: false },
          );
        }
      } else if (targetRound === 2) {
        contest.round2.activeStarIndex = null;
        contest.round2.completedStars = [];
        contest.round2.showAnswerOnStage = false;
        contest.teams = contest.teams.map((t: Team) => ({
          ...t,
          hasStructuredScores: true,
          round2Score: 0,
          assignedRound2Question: null,
        }));
        this.recomputeTeamTotals(contest);
        this.applyStepTransition(contestId, contest, {
          isStarted: true,
          round: 2,
          questionIndex: -1,
          state: 'assign-question',
        });
      } else if (targetRound === 3) {
        contest.teams = contest.teams.map((t: Team) => ({
          ...t,
          hasStructuredScores: true,
          round3Scores: {},
          round3Score: 0,
        }));
        this.recomputeTeamTotals(contest);
        if (contest.round3.questions.length > 0) {
          this.applyStepTransition(
            contestId,
            contest,
            { isStarted: true, round: 3, questionIndex: 0, state: 'question' },
            { explicitReviewMode: false },
          );
        }
      }
    } else if (payload.scope === 'question') {
      const targetRound = payload.round ?? contest.currentRound;
      if (targetRound === 1) {
        const qIdx = payload.questionIndex ?? contest.round1.currentQuestion;
        if (qIdx >= 0 && qIdx < contest.round1.questions.length) {
          contest.round1.questions[qIdx] = {
            ...contest.round1.questions[qIdx],
            startedDate: undefined,
            teamAnswers: [],
          };
          const key = String(qIdx);
          contest.teams = contest.teams.map((t: Team) => {
            const nextR1 = { ...(t.round1Scores || {}) };
            delete nextR1[key];
            return { ...t, hasStructuredScores: true, round1Scores: nextR1 };
          });
          this.recomputeTeamTotals(contest);
          this.applyStepTransition(
            contestId,
            contest,
            { isStarted: true, round: 1, questionIndex: qIdx, state: 'question' },
            { explicitReviewMode: false },
          );
        }
      } else if (targetRound === 3) {
        const qIdx = payload.questionIndex ?? contest.round3.currentQuestion;
        if (qIdx >= 0 && qIdx < contest.round3.questions.length) {
          const key = String(qIdx);
          contest.teams = contest.teams.map((t: Team) => {
            const nextR3 = { ...(t.round3Scores || {}) };
            delete nextR3[key];
            return { ...t, hasStructuredScores: true, round3Scores: nextR3 };
          });
          this.recomputeTeamTotals(contest);
          this.applyStepTransition(
            contestId,
            contest,
            { isStarted: true, round: 3, questionIndex: qIdx, state: 'question' },
            { explicitReviewMode: false },
          );
        }
      }
    }

    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, 'question-reveal');
    return saved;
  }

  // ==================== SYNCHRONIZED TIMER ====================

  public async controlTimer(
    contestId: string,
    payload: {
      action: 'start' | 'pause' | 'resume' | 'reset' | 'add';
      duration?: number;
      deltaSeconds?: number;
    },
  ) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    const getDefaultDuration = () => {
      if (contest.currentRound === 1) {
        const q = contest.round1.questions[contest.round1.currentQuestion];
        return q?.time || 30;
      }
      if (contest.currentRound === 2) {
        const idx = contest.round2.activeStarIndex;
        if (idx !== null && idx !== undefined) {
          return contest.round2.questions[idx]?.time || 60;
        }
        return 60;
      }
      if (contest.currentRound === 3) {
        const q = contest.round3.questions[contest.round3.currentQuestion];
        return q?.time || 15;
      }
      return 15;
    };

    const now = Date.now();
    let cue: SoundCue | undefined;

    if (payload.action === 'start') {
      const dur =
        payload.duration && payload.duration > 0
          ? payload.duration
          : contest.timer.duration > 0
            ? contest.timer.duration
            : getDefaultDuration();
      const endsAt = now + dur * 1000;
      contest.timer = {
        status: 'running',
        duration: dur,
        remainingMs: dur * 1000,
        endsAt,
      };
      if (
        contest.currentRound === 1 &&
        contest.currentState === 'question' &&
        contest.round1.questions[contest.round1.currentQuestion]
      ) {
        contest.round1.questions[contest.round1.currentQuestion].startedDate =
          now;
      }
      this.scheduleTimerExpiration(contestId, endsAt);
    } else if (payload.action === 'pause') {
      this.clearScheduledTimer(contestId);
      if (contest.timer.status === 'running' && contest.timer.endsAt) {
        const remainingMs = Math.max(0, contest.timer.endsAt - now);
        contest.timer = {
          ...contest.timer,
          status: remainingMs > 0 ? 'paused' : 'ended',
          remainingMs,
          endsAt: null,
        };
      }
    } else if (payload.action === 'resume') {
      if (contest.timer.status === 'paused' && contest.timer.remainingMs > 0) {
        const endsAt = now + contest.timer.remainingMs;
        contest.timer = {
          ...contest.timer,
          status: 'running',
          endsAt,
        };
        this.scheduleTimerExpiration(contestId, endsAt);
      }
    } else if (payload.action === 'reset') {
      this.clearScheduledTimer(contestId);
      const dur =
        payload.duration && payload.duration > 0
          ? payload.duration
          : getDefaultDuration();
      contest.timer = {
        status: 'idle',
        duration: dur,
        remainingMs: dur * 1000,
        endsAt: null,
      };
    } else if (payload.action === 'add') {
      const deltaMs = (payload.deltaSeconds || 10) * 1000;
      if (contest.timer.status === 'running' && contest.timer.endsAt) {
        const newEndsAt = Math.max(now + 1000, contest.timer.endsAt + deltaMs);
        contest.timer = {
          ...contest.timer,
          duration: Math.max(1, contest.timer.duration + (payload.deltaSeconds || 10)),
          endsAt: newEndsAt,
          remainingMs: newEndsAt - now,
        };
        this.scheduleTimerExpiration(contestId, newEndsAt);
      } else {
        const newRem = Math.max(1000, (contest.timer.remainingMs || 0) + deltaMs);
        contest.timer = {
          ...contest.timer,
          status: contest.timer.status === 'ended' ? 'paused' : contest.timer.status,
          duration: Math.max(1, Math.ceil(newRem / 1000)),
          remainingMs: newRem,
          endsAt: null,
        };
      }
    }

    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, cue, false);
    return saved;
  }

  // ==================== ROUND-SPECIFIC OPERATIONS ====================

  public async updateRound2Star(
    contestId: string,
    payload: {
      activeStarIndex?: number | null;
      toggleCompletedStar?: number;
      showAnswerOnStage?: boolean;
    },
  ) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    let cue: SoundCue | undefined;
    const completed = new Set<number>(contest.round2.completedStars || []);

    if (payload.toggleCompletedStar !== undefined) {
      if (completed.has(payload.toggleCompletedStar)) {
        completed.delete(payload.toggleCompletedStar);
      } else {
        completed.add(payload.toggleCompletedStar);
      }
    }

    if (payload.activeStarIndex !== undefined) {
      // Closing an open star automatically marks it completed
      if (
        payload.activeStarIndex === null &&
        contest.round2.activeStarIndex !== null &&
        contest.round2.activeStarIndex !== undefined
      ) {
        completed.add(contest.round2.activeStarIndex);
        this.clearScheduledTimer(contestId);
        contest.timer = {
          status: 'idle',
          duration: 60,
          remainingMs: 60000,
          endsAt: null,
        };
      }

      contest.round2.activeStarIndex = payload.activeStarIndex;

      if (payload.activeStarIndex !== null) {
        contest.round2.showAnswerOnStage = false;
        const q = contest.round2.questions[payload.activeStarIndex];
        const dur = q?.time || 60;
        this.clearScheduledTimer(contestId);
        contest.timer = {
          status: 'idle',
          duration: dur,
          remainingMs: dur * 1000,
          endsAt: null,
        };
        cue = 'star-open';
      }
    }

    if (payload.showAnswerOnStage !== undefined) {
      contest.round2.showAnswerOnStage = Boolean(payload.showAnswerOnStage);
      if (contest.round2.showAnswerOnStage) {
        cue = 'answer-reveal';
      }
    }

    contest.round2.completedStars = Array.from(completed).sort((a, b) => a - b);

    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, cue);
    return saved;
  }

  public async updateRound2Scores(
    contestId: string,
    scores: Record<string, number>,
  ) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    contest.teams = contest.teams.map((t: Team) => {
      if (scores[t.name] !== undefined) {
        return {
          ...t,
          hasStructuredScores: true,
          round2Score: Number(scores[t.name]) || 0,
        };
      }
      return t;
    });

    this.recomputeTeamTotals(contest);
    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, undefined, false);
    return saved;
  }

  public async setRound3Finalists(contestId: string, teamNames: string[]) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    const set = new Set(teamNames);
    contest.teams = contest.teams.map((t: Team) => ({
      ...t,
      isRound3Finalist: set.has(t.name),
    }));

    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, undefined, false);
    return saved;
  }

  public async saveRound3Scores(
    contestId: string,
    payload: {
      questionIndex: number;
      scores: Record<string, number>;
      advanceToScoreboard?: boolean;
    },
  ) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    const key = String(payload.questionIndex);
    contest.teams = contest.teams.map((t: Team) => {
      if (payload.scores[t.name] !== undefined) {
        const nextR3 = { ...(t.round3Scores || {}) };
        nextR3[key] = Number(payload.scores[t.name]) || 0;
        return {
          ...t,
          hasStructuredScores: true,
          round3Scores: nextR3,
        };
      }
      return t;
    });

    this.recomputeTeamTotals(contest);

    let cue: SoundCue | undefined;
    if (payload.advanceToScoreboard) {
      cue = this.applyStepTransition(contestId, contest, {
        isStarted: true,
        round: 3,
        questionIndex: payload.questionIndex,
        state: 'score-board',
      });
    }

    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, cue);
    return saved;
  }

  public async overrideRound1Score(
    contestId: string,
    payload: { questionIndex: number; teamName: string; score: number },
  ) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    const key = String(payload.questionIndex);
    const nextScore = Number(payload.score) || 0;

    contest.teams = contest.teams.map((t: Team) => {
      if (t.name === payload.teamName) {
        const nextR1 = { ...(t.round1Scores || {}) };
        nextR1[key] = nextScore;
        return {
          ...t,
          hasStructuredScores: true,
          round1Scores: nextR1,
        };
      }
      return t;
    });

    const q = contest.round1.questions[payload.questionIndex];
    if (q) {
      q.teamAnswers = (q.teamAnswers || []).map((a) =>
        a.teamName === payload.teamName
          ? { ...a, pointsAwarded: nextScore }
          : a,
      );
    }

    this.recomputeTeamTotals(contest);
    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, undefined, false);
    return saved;
  }

  public async updateSettings(
    contestId: string,
    partialSettings: Partial<ContestSettings>,
  ) {
    const doc = await this.contestModel.findById(contestId).lean();
    if (!doc) throw new NotFoundException('Contest not found');
    const contest = this.normalizeContest(doc);

    contest.settings = {
      ...contest.settings,
      ...partialSettings,
    };

    const saved = await this.persistContest(contestId, contest);
    this.broadcast(contestId, saved, undefined, false);
    return saved;
  }

  // ==================== CONTESTANT SUBMISSION ====================

  public async contestantSubmitRound1(body: {
    contestId: string;
    teamName: string;
    questionIndex: number;
    answer: string;
  }) {
    try {
      const { contestId, teamName, questionIndex, answer } = body;

      const doc = await this.contestModel.findById(contestId).lean();
      if (!doc) {
        return { success: false, error: 'Không tìm thấy cuộc thi' };
      }

      const contest = this.normalizeContest(doc);

      if (!contest.isStarted || contest.currentRound !== 1) {
        return { success: false, error: 'Hiện không ở Vòng 1' };
      }

      if (contest.currentState !== 'question' || contest.settings.reviewMode) {
        return { success: false, error: 'Câu hỏi đã khóa trả lời' };
      }

      if (questionIndex !== contest.round1.currentQuestion) {
        return { success: false, error: 'Câu hỏi không khớp trạng thái hiện tại' };
      }

      if (contest.timer.status === 'idle') {
        return { success: false, error: 'Chờ bắt đầu tính giờ để trả lời' };
      }

      if (contest.timer.status === 'ended') {
        return { success: false, error: 'Đã hết thời gian trả lời' };
      }

      const now = Date.now();
      if (
        contest.timer.status === 'running' &&
        contest.timer.endsAt &&
        now > contest.timer.endsAt + 750
      ) {
        return { success: false, error: 'Đã hết thời gian trả lời' };
      }

      const question = contest.round1.questions[questionIndex];
      if (!question) {
        return { success: false, error: 'Câu hỏi không hợp lệ' };
      }

      const existed = question.teamAnswers?.find(
        (t) => t.teamName === teamName,
      );
      if (existed) {
        return { success: false, error: 'Đội đã trả lời câu hỏi này' };
      }

      const isCorrect = question.correctAnswer === answer;
      const elapsedMs = question.startedDate
        ? Math.max(0, now - question.startedDate)
        : 0;

      const updateResult = await this.contestModel.updateOne(
        {
          _id: contestId,
          [`round1.questions.${questionIndex}.teamAnswers.teamName`]: {
            $ne: teamName,
          },
        },
        {
          $push: {
            [`round1.questions.${questionIndex}.teamAnswers`]: {
              teamName,
              answerLabel: answer,
              isCorrect,
              submittedAt: now,
              elapsedMs,
              pointsAwarded: 0,
            },
          },
        },
      );

      if (updateResult.modifiedCount === 0) {
        return { success: false, error: 'Đội đã trả lời câu hỏi này' };
      }

      // Reload & check if all teams have submitted -> auto-reveal if enabled
      const freshDoc = await this.contestModel.findById(contestId).lean();
      const freshContest = this.normalizeContest(freshDoc);
      const answeredCount =
        freshContest.round1.questions[questionIndex]?.teamAnswers?.length || 0;
      const totalTeams = freshContest.teams.length;

      if (
        totalTeams > 0 &&
        answeredCount >= totalTeams &&
        freshContest.settings.autoRevealOnTimeout
      ) {
        this.clearScheduledTimer(contestId);
        this.scoreRound1Question(freshContest, questionIndex);
        freshContest.currentState = 'show-answer';
        freshContest.timer = {
          status: 'ended',
          duration: freshContest.timer.duration,
          remainingMs: 0,
          endsAt: null,
        };
        const saved = await this.persistContest(contestId, freshContest);
        this.broadcast(contestId, saved, 'answer-reveal');
      } else {
        this.broadcast(contestId, freshContest, undefined, false);
      }

      return {
        success: true,
        isCorrect,
        elapsedMs,
      };
    } catch (error) {
      console.error('contestantSubmitRound1 error:', error);
      return { success: false, error: 'Lỗi hệ thống khi gửi đáp án' };
    }
  }
}
