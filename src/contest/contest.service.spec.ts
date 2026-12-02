import { ContestService } from './contest.service';

describe('ContestService — Flow & State Machine', () => {
  let service: ContestService;
  let storedDoc: any;
  let mockModel: any;
  let mockStructureService: any;
  let broadcasted: Array<{ contestId: string; event: string; payload: any }>;

  beforeEach(() => {
    broadcasted = [];
    storedDoc = {
      _id: 'contest-1',
      name: 'Đấu Trường Nhi Khoa Test',
      isStarted: false,
      currentRound: 1,
      currentState: 'waiting',
      round1: {
        currentQuestion: -1,
        questions: [
          {
            question: 'Câu 1 Vòng 1',
            choices: [
              { label: 'A', text: 'Đáp án A' },
              { label: 'B', text: 'Đáp án B' },
            ],
            correctAnswer: 'A',
            time: 30,
            teamAnswers: [],
          },
          {
            question: 'Câu 2 Vòng 1',
            choices: [
              { label: 'A', text: 'Đáp án A' },
              { label: 'B', text: 'Đáp án B' },
            ],
            correctAnswer: 'B',
            time: 20,
            teamAnswers: [],
          },
        ],
      },
      round2: {
        currentQuestion: -1,
        activeStarIndex: null,
        completedStars: [],
        questions: [
          { question: 'Sao 1', choices: [], correctAnswer: 'ĐA Sao 1', time: 60, teamAnswers: [] },
          { question: 'Sao 2', choices: [], correctAnswer: 'ĐA Sao 2', time: 60, teamAnswers: [] },
          { question: 'Sao 3', choices: [], correctAnswer: 'ĐA Sao 3', time: 60, teamAnswers: [] },
        ],
      },
      round3: {
        currentQuestion: -1,
        questions: [
          {
            question: 'Tình huống lâm sàng 1',
            choices: [{ label: '', text: 'Viêm phổi cộng đồng' }],
            correctAnswer: 'Viêm phổi cộng đồng',
            time: 15,
            teamAnswers: [],
          },
        ],
      },
      teams: [
        { name: 'Đội Alpha', password: '123', color: '#2f846f', totalScore: 0 },
        { name: 'Đội Beta', password: '123', color: '#1976d2', totalScore: 0 },
        { name: 'Đội Gamma', password: '123', color: '#e65100', totalScore: 0 },
      ],
      timer: { status: 'idle', duration: 30, remainingMs: 30000, endsAt: null },
      settings: {
        autoStartTimer: true,
        autoRevealOnTimeout: true,
        round3ScoreMode: 'separate',
        stageOverlay: 'none',
        reviewMode: false,
      },
    };

    mockModel = {
      findById: jest.fn(() => ({
        lean: jest.fn(async () => JSON.parse(JSON.stringify(storedDoc))),
      })),
      findByIdAndUpdate: jest.fn((_id, update) => {
        const setPayload = update.$set || update;
        storedDoc = { ...storedDoc, ...JSON.parse(JSON.stringify(setPayload)) };
        return {
          lean: jest.fn(async () => JSON.parse(JSON.stringify(storedDoc))),
        };
      }),
      updateOne: jest.fn(async (_filter, update) => {
        if (update.$push) {
          const key = Object.keys(update.$push)[0];
          const match = key.match(/^round1\.questions\.(\d+)\.teamAnswers$/);
          if (match) {
            const qIdx = Number(match[1]);
            const entry = update.$push[key];
            const existing = storedDoc.round1.questions[qIdx].teamAnswers.find(
              (a: any) => a.teamName === entry.teamName,
            );
            if (existing) return { modifiedCount: 0 };
            storedDoc.round1.questions[qIdx].teamAnswers.push(entry);
            return { modifiedCount: 1 };
          }
        }
        return { modifiedCount: 0 };
      }),
    };

    mockStructureService = {};

    service = new ContestService(mockStructureService, mockModel);
    service.setBroadcaster((contestId, event, payload) => {
      broadcasted.push({ contestId, event, payload });
    });
  });

  afterEach(() => {
    service.onModuleDestroy();
  });

  it('builds exact ordered step sequence including Round 3 4-step flow and Final Summary', () => {
    const normalized = service.normalizeContest(storedDoc);
    const steps = service.buildStepSequence(normalized);

    // Waiting (1) + R1 (2*3=6) + R2 (3) + R3 (1*4=4) + Final (1) = 15 steps
    expect(steps).toHaveLength(15);
    expect(steps[0].state).toBe('waiting');

    // Verify exact Round 3 flow: question -> show-answer -> grading -> score-board
    const r3Steps = steps.filter((s) => s.round === 3);
    expect(r3Steps.map((s) => s.state)).toEqual([
      'question',
      'show-answer',
      'grading',
      'score-board',
    ]);

    expect(steps[steps.length - 1]).toMatchObject({
      round: 4,
      state: 'final-result',
    });
  });

  it('scores Round 1 deterministically by speed and never double-counts when navigating back & forward', async () => {
    // Start -> R1 Q0
    let state = await service.handleNext('contest-1');
    expect(state.currentRound).toBe(1);
    expect(state.round1.currentQuestion).toBe(0);
    expect(state.currentState).toBe('question');
    expect(state.timer.status).toBe('running');

    // Beta answers first (correct), Alpha answers second (correct), Gamma answers wrong -> all 3 answered -> auto-reveal!
    await service.contestantSubmitRound1({
      contestId: 'contest-1',
      teamName: 'Đội Beta',
      questionIndex: 0,
      answer: 'A',
    });
    await service.contestantSubmitRound1({
      contestId: 'contest-1',
      teamName: 'Đội Alpha',
      questionIndex: 0,
      answer: 'A',
    });
    await service.contestantSubmitRound1({
      contestId: 'contest-1',
      teamName: 'Đội Gamma',
      questionIndex: 0,
      answer: 'B',
    });

    // Auto-revealed to show-answer because all 3 teams submitted!
    state = await service.adminGetContestById('contest-1');
    expect(state.currentState).toBe('show-answer');
    expect(state.teams.find((t: any) => t.name === 'Đội Beta').totalScore).toBe(20);
    expect(state.teams.find((t: any) => t.name === 'Đội Alpha').totalScore).toBe(15);
    expect(state.teams.find((t: any) => t.name === 'Đội Gamma').totalScore).toBe(0);

    // Navigate back for appeal review (must enter reviewMode & preserve answers/scores!)
    state = await service.handlePrev('contest-1');
    expect(state.currentState).toBe('question');
    expect(state.settings.reviewMode).toBe(true);
    expect(state.timer.status).toBe('ended');

    // Navigate forward again -> scores must NOT double-count!
    state = await service.handleNext('contest-1');
    expect(state.currentState).toBe('show-answer');
    expect(state.teams.find((t: any) => t.name === 'Đội Beta').totalScore).toBe(20);
    expect(state.teams.find((t: any) => t.name === 'Đội Alpha').totalScore).toBe(15);
  });

  it('supports Round 2 remote star control, preserves team colors on score update, and auto-selects Top 2 for Round 3', async () => {
    await service.handleJump('contest-1', { round: 2, state: 'question' });

    // Open star #2 remotely
    let state = await service.updateRound2Star('contest-1', { activeStarIndex: 1 });
    expect(state.round2.activeStarIndex).toBe(1);

    // Close star #2 -> auto-marks star 1 as completed
    state = await service.updateRound2Star('contest-1', { activeStarIndex: null });
    expect(state.round2.activeStarIndex).toBeNull();
    expect(state.round2.completedStars).toContain(1);

    // Update Round 2 scores without wiping colors
    state = await service.updateRound2Scores('contest-1', {
      'Đội Alpha': 30,
      'Đội Beta': 10,
      'Đội Gamma': 40,
    });
    expect(state.teams.find((t: any) => t.name === 'Đội Gamma').color).toBe('#e65100');
    expect(state.teams.find((t: any) => t.name === 'Đội Gamma').totalScore).toBe(40);

    // Enter Round 3 -> Top 2 (Gamma 40, Alpha 30) automatically become finalists!
    state = await service.handleJump('contest-1', {
      round: 3,
      questionIndex: 0,
      state: 'question',
    });
    const finalists = state.teams.filter((t: any) => t.isRound3Finalist).map((t: any) => t.name);
    expect(finalists.sort()).toEqual(['Đội Alpha', 'Đội Gamma']);

    // Follow exact Round 3 flow: question -> show-answer -> grading -> save & advance to score-board
    state = await service.handleNext('contest-1');
    expect(state.currentState).toBe('show-answer');
    state = await service.handleNext('contest-1');
    expect(state.currentState).toBe('grading');

    state = await service.saveRound3Scores('contest-1', {
      questionIndex: 0,
      scores: { 'Đội Alpha': 20, 'Đội Gamma': 10 },
      advanceToScoreboard: true,
    });
    expect(state.currentState).toBe('score-board');
    expect(state.teams.find((t: any) => t.name === 'Đội Alpha').round3Score).toBe(20);
    expect(state.teams.find((t: any) => t.name === 'Đội Alpha').totalScore).toBe(50);

    // Next -> Final Result Summary
    state = await service.handleNext('contest-1');
    expect(state.currentState).toBe('final-result');
  });

  it('supports granular question reset and full contest reset while keeping questions & teams', async () => {
    await service.handleNext('contest-1'); // R1 Q0
    await service.contestantSubmitRound1({
      contestId: 'contest-1',
      teamName: 'Đội Alpha',
      questionIndex: 0,
      answer: 'A',
    });
    await service.handleNext('contest-1'); // show-answer
    expect((await service.adminGetContestById('contest-1')).teams[0].totalScore).toBe(20);

    // Reset only Q0
    let state = await service.resetContest('contest-1', {
      scope: 'question',
      round: 1,
      questionIndex: 0,
    });
    expect(state.round1.questions[0].teamAnswers).toHaveLength(0);
    expect(state.teams[0].totalScore).toBe(0);
    expect(state.currentState).toBe('question');
    expect(state.settings.reviewMode).toBe(false);

    // Full reset keeps all teams & questions intact
    state = await service.resetContest('contest-1', { scope: 'all' });
    expect(state.isStarted).toBe(false);
    expect(state.currentState).toBe('waiting');
    expect(state.teams).toHaveLength(3);
    expect(state.round1.questions).toHaveLength(2);
  });

  it('auto-reveals and scores Round 1 when server timer expires (endsAt <= Date.now())', async () => {
    await service.handleNext('contest-1'); // R1 Q0
    await service.contestantSubmitRound1({
      contestId: 'contest-1',
      teamName: 'Đội Alpha',
      questionIndex: 0,
      answer: 'A',
    });

    // Simulate expired timestamp in DB (as happens when setTimeout fires after endsAt)
    const pastEndsAt = Date.now() - 200;
    storedDoc.timer = {
      status: 'running',
      duration: 30,
      remainingMs: 30000,
      endsAt: pastEndsAt,
    };

    await service.handleTimerExpired('contest-1', pastEndsAt);

    const state = await service.adminGetContestById('contest-1');
    expect(state.currentState).toBe('show-answer');
    expect(state.timer.status).toBe('ended');
    expect(state.teams.find((t: any) => t.name === 'Đội Alpha').totalScore).toBe(20);
  });
});
