import { OnModuleInit } from '@nestjs/common';
import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { ContestService, SoundCue } from './contest/contest.service';
import { ContestSettings } from './contest/schemas/contest.schema';

interface ClientMeta {
  contestId: string;
  role: 'admin' | 'stage' | 'viewer' | 'contestant';
  teamName?: string;
}

@WebSocketGateway({
  transports: ['websocket', 'polling'],
  cors: {
    origin: '*',
  },
})
export class AppGateway implements OnModuleInit {
  @WebSocketServer()
  server: Server;

  private clientMeta = new Map<string, ClientMeta>();

  constructor(private readonly contestService: ContestService) {}

  onModuleInit() {
    this.contestService.setBroadcaster((contestId, event, payload) => {
      if (this.server) {
        this.server.to(contestId).emit(event, payload);
      }
    });
  }

  private getRoomPresence(contestId: string) {
    let admins = 0;
    let stages = 0;
    const teamsSet = new Set<string>();

    this.clientMeta.forEach((meta) => {
      if (meta.contestId !== contestId) return;
      if (meta.role === 'admin') admins += 1;
      else if (meta.role === 'stage' || meta.role === 'viewer') stages += 1;
      else if (meta.role === 'contestant' && meta.teamName) {
        teamsSet.add(meta.teamName);
      }
    });

    return {
      admins,
      stages,
      teams: Array.from(teamsSet),
    };
  }

  private broadcastPresence(contestId: string) {
    if (!this.server) return;
    this.server
      .to(contestId)
      .emit('presence-updated', this.getRoomPresence(contestId));
  }

  async handleConnection(client: Socket) {
    const contestId = client.handshake.query.contestId as string;
    if (!contestId) {
      client.disconnect();
      return;
    }

    const rawRole = (client.handshake.query.role as string) || 'contestant';
    const role: ClientMeta['role'] =
      rawRole === 'admin' ||
      rawRole === 'stage' ||
      rawRole === 'viewer' ||
      rawRole === 'contestant'
        ? rawRole
        : 'contestant';
    const teamName = client.handshake.query.teamName as string | undefined;

    client.join(contestId);
    this.clientMeta.set(client.id, { contestId, role, teamName });

    this.broadcastPresence(contestId);

    // Push immediate current state + serverNow to the newly joined socket
    try {
      const contest = await this.contestService.adminGetContestById(contestId);
      client.emit('contest-updated', {
        contest,
        serverNow: Date.now(),
        cue: null,
      });
    } catch {
      // Contest may not exist yet or invalid id
    }
  }

  handleDisconnect(client: Socket) {
    const meta = this.clientMeta.get(client.id);
    if (meta) {
      this.clientMeta.delete(client.id);
      this.broadcastPresence(meta.contestId);
    }
  }

  @SubscribeMessage('ping')
  handlePing(@MessageBody() data: any) {
    return { event: 'pong', data: { ...data, serverNow: Date.now() } };
  }

  @SubscribeMessage('get-presence')
  handleGetPresence(@MessageBody() data: { contestId: string }) {
    return this.getRoomPresence(data.contestId);
  }

  @SubscribeMessage('next')
  async handleNext(@MessageBody() data: { contestId: string }) {
    return await this.contestService.handleNext(data.contestId);
  }

  @SubscribeMessage('prev')
  async handlePrev(@MessageBody() data: { contestId: string }) {
    return await this.contestService.handlePrev(data.contestId);
  }

  @SubscribeMessage('jump')
  async handleJump(
    @MessageBody()
    data: {
      contestId: string;
      round: number;
      questionIndex?: number;
      state?: string;
      reviewMode?: boolean;
    },
  ) {
    return await this.contestService.handleJump(data.contestId, {
      round: data.round,
      questionIndex: data.questionIndex,
      state: data.state,
      reviewMode: data.reviewMode,
    });
  }

  @SubscribeMessage('submit')
  async handleSubmit(
    @MessageBody()
    data: {
      contestId: string;
      teamName: string;
      questionIndex: number;
      answer: string;
    },
  ) {
    return await this.contestService.contestantSubmitRound1(data);
  }

  // Legacy event compatibility (now properly room-scoped & server-authoritative!)
  @SubscribeMessage('start-timer-admin')
  async handleStartTimer(
    @MessageBody() data: { contestId?: string; duration?: number },
    @ConnectedSocket() client: Socket,
  ) {
    const contestId = data?.contestId || this.clientMeta.get(client.id)?.contestId;
    if (!contestId) return;
    return await this.contestService.controlTimer(contestId, {
      action: 'start',
      duration: data?.duration,
    });
  }

  @SubscribeMessage('timer-control')
  async handleTimerControl(
    @MessageBody()
    data: {
      contestId: string;
      action: 'start' | 'pause' | 'resume' | 'reset' | 'add';
      duration?: number;
      deltaSeconds?: number;
    },
  ) {
    return await this.contestService.controlTimer(data.contestId, {
      action: data.action,
      duration: data.duration,
      deltaSeconds: data.deltaSeconds,
    });
  }

  @SubscribeMessage('round2-star')
  async handleRound2Star(
    @MessageBody()
    data: {
      contestId: string;
      activeStarIndex?: number | null;
      toggleCompletedStar?: number;
      showAnswerOnStage?: boolean;
    },
  ) {
    return await this.contestService.updateRound2Star(data.contestId, {
      activeStarIndex: data.activeStarIndex,
      toggleCompletedStar: data.toggleCompletedStar,
      showAnswerOnStage: data.showAnswerOnStage,
    });
  }

  @SubscribeMessage('update-settings')
  async handleUpdateSettings(
    @MessageBody()
    data: {
      contestId: string;
      settings: Partial<ContestSettings>;
    },
  ) {
    return await this.contestService.updateSettings(
      data.contestId,
      data.settings,
    );
  }

  @SubscribeMessage('reset-contest')
  async handleResetContest(
    @MessageBody()
    data: {
      contestId: string;
      scope: 'all' | 'round' | 'question';
      round?: number;
      questionIndex?: number;
    },
  ) {
    return await this.contestService.resetContest(data.contestId, {
      scope: data.scope,
      round: data.round,
      questionIndex: data.questionIndex,
    });
  }

  @SubscribeMessage('play-sound-admin')
  handlePlaySound(
    @MessageBody() data: { contestId: string; sound: SoundCue },
  ) {
    if (!data?.contestId || !data?.sound) return;
    this.server.to(data.contestId).emit('play-sound', {
      sound: data.sound,
      timestamp: Date.now(),
    });
  }
}
