import { Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { ContestService } from './contest.service';
import { ContestSettings, Team } from './schemas/contest.schema';

@Controller('contest')
export class ContestController {
  constructor(private readonly contestService: ContestService) {}

  @Get('admin')
  public async adminGetAllContest() {
    return await this.contestService.adminGetAllContest();
  }

  @Post('admin')
  public async adminCreateContest(
    @Body() body: { contestStructureId: string; name: string },
  ) {
    return await this.contestService.adminCreateContest(
      body.contestStructureId,
      body.name,
    );
  }

  @Get('/admin/:id')
  public async adminGetContestById(@Param('id') id: string) {
    return await this.contestService.adminGetContestById(id);
  }

  @Delete('admin/:id')
  public async adminDeleteContest(@Param('id') id: string) {
    return await this.contestService.adminDeleteContest(id);
  }

  @Post('admin/:id/clone')
  public async adminCloneContest(
    @Param('id') id: string,
    @Body() body: { name?: string; keepTeams?: boolean },
  ) {
    return await this.contestService.adminCloneContest(id, body || {});
  }

  @Post('admin/:id/teams')
  public async adminUpdateContestTeams(
    @Param('id') id: string,
    @Body() body: { teams: Partial<Team>[] },
  ) {
    return await this.contestService.adminUpdateContestTeams(id, body.teams);
  }

  @Post('admin/:id/start-contest')
  public async adminStartContest(@Param('id') id: string) {
    return await this.contestService.adminStartContest(id);
  }

  @Post('admin/:id/navigate')
  public async adminNavigate(
    @Param('id') id: string,
    @Body()
    body: {
      action: 'next' | 'prev' | 'jump';
      round?: number;
      questionIndex?: number;
      state?: string;
      reviewMode?: boolean;
    },
  ) {
    if (body.action === 'prev') {
      return await this.contestService.handlePrev(id);
    }
    if (body.action === 'jump') {
      return await this.contestService.handleJump(id, {
        round: body.round ?? 1,
        questionIndex: body.questionIndex,
        state: body.state,
        reviewMode: body.reviewMode,
      });
    }
    return await this.contestService.handleNext(id);
  }

  @Post('admin/:id/reset')
  public async adminResetContest(
    @Param('id') id: string,
    @Body()
    body: {
      scope: 'all' | 'round' | 'question';
      round?: number;
      questionIndex?: number;
    },
  ) {
    return await this.contestService.resetContest(id, body);
  }

  @Post('admin/:id/timer')
  public async adminControlTimer(
    @Param('id') id: string,
    @Body()
    body: {
      action: 'start' | 'pause' | 'resume' | 'reset' | 'add';
      duration?: number;
      deltaSeconds?: number;
    },
  ) {
    return await this.contestService.controlTimer(id, body);
  }

  @Post('admin/:id/round2-star')
  public async adminUpdateRound2Star(
    @Param('id') id: string,
    @Body()
    body: {
      activeStarIndex?: number | null;
      toggleCompletedStar?: number;
      showAnswerOnStage?: boolean;
    },
  ) {
    return await this.contestService.updateRound2Star(id, body);
  }

  @Post('admin/:id/round2-scores')
  public async adminUpdateRound2Scores(
    @Param('id') id: string,
    @Body() body: { scores: Record<string, number> },
  ) {
    return await this.contestService.updateRound2Scores(id, body.scores || {});
  }

  @Post('admin/:id/round3-finalists')
  public async adminSetRound3Finalists(
    @Param('id') id: string,
    @Body() body: { teamNames: string[] },
  ) {
    return await this.contestService.setRound3Finalists(
      id,
      body.teamNames || [],
    );
  }

  @Post('admin/:id/round3-scores')
  public async adminSaveRound3Scores(
    @Param('id') id: string,
    @Body()
    body: {
      questionIndex: number;
      scores: Record<string, number>;
      advanceToScoreboard?: boolean;
    },
  ) {
    return await this.contestService.saveRound3Scores(id, body);
  }

  @Post('admin/:id/round1-score-override')
  public async adminOverrideRound1Score(
    @Param('id') id: string,
    @Body() body: { questionIndex: number; teamName: string; score: number },
  ) {
    return await this.contestService.overrideRound1Score(id, body);
  }

  @Post('admin/:id/settings')
  public async adminUpdateSettings(
    @Param('id') id: string,
    @Body() body: Partial<ContestSettings>,
  ) {
    return await this.contestService.updateSettings(id, body || {});
  }

  @Post('contestant/login')
  public async contestantLogin(
    @Body()
    body: {
      contestId: string;
      teamName: string;
      password: string;
    },
  ) {
    return await this.contestService.login(body);
  }

  @Post('contestant/submit')
  public async contestantSubmiRound1(
    @Body()
    body: {
      contestId: string;
      teamName: string;
      questionIndex: number;
      answer: string;
    },
  ) {
    return await this.contestService.contestantSubmitRound1(body);
  }
}
