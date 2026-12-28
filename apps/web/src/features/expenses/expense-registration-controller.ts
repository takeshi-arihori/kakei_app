import { ExternalStore } from '../../shared/lib/external-store';
import { OperationId } from '../../shared/lib/operation-id';
import type {
  AuthenticationResult,
  AuthenticationSession,
} from '../authentication/authentication-client';
import { sendWithSession } from '../authentication/session-mutation';
import {
  initialRegistrationState,
  isUnsettled,
  transition,
  type ClosedReason,
  type ExpenseRegistrationEvent,
  type ExpenseRegistrationViewState,
  type StopReason,
} from './expense-registration-state';
import type {
  ActiveParticipant,
  ExpenseGroup,
} from './graphql/group-expenses-response';
import type { ExpenseRegistrationClient } from './graphql/register-expense-client';
import { tokyoDateOf, type ExpenseFormValues } from './schemas/expense-input';

/** Server Componentが確かめた、登録画面を開いた時点の値。 */
export interface ExpenseRegistrationTarget {
  /** 登録先のGroup。 */
  readonly groupId: string;
  /** Active参加者。`isMe`の1人を、この画面を開いた本人とする。 */
  readonly participants: readonly ActiveParticipant[];
  /** Asia/Tokyoの今日。 */
  readonly today: string;
}

/** 登録画面が使う能力。画面組立だけが実体を渡し、Testは差し替える。 */
export interface ExpenseRegistrationDependencies {
  /** @returns 現在SessionのCSRF Token、または未認証・障害・上限超過。 */
  readonly inspectSession: () => Promise<
    AuthenticationResult<AuthenticationSession>
  >;
  /** 同一Origin`/graphql`への登録と参加者の取り直し。 */
  readonly client: ExpenseRegistrationClient;
  /** @returns 暗号学的乱数による小文字UUIDv4（`crypto.randomUUID()`）。 */
  readonly newOperationId: () => string;
  /** @returns 発生日の上限に使う現在時刻。 */
  readonly now: () => Date;
  /** ログイン画面へ移す。戻り先URLは渡さない。 */
  readonly onAuthenticationRequired: () => void;
}

const actorOf = (participants: readonly ActiveParticipant[]) =>
  participants.find(({ isMe }) => isMe)?.participantId;

/**
 * 支出の登録を管理する局所Controller（ADR `manual-expense-public-contract` §6、#342 §2・§4・§5）。
 * 入力の検査と状態遷移は`transition`、操作IDの寿命は`OperationId`に任せ、ここでは通信の順と結果の対応だけを決める。
 */
export class ExpenseRegistrationController {
  private readonly store: ExternalStore<ExpenseRegistrationViewState>;
  private readonly operationId: OperationId;

  /**
   * @param target 登録先と、画面を開いた時点の参加者。
   * @param dependencies Session確認・送信・乱数・時計・遷移の能力。
   */
  constructor(
    private readonly target: ExpenseRegistrationTarget,
    private readonly dependencies: ExpenseRegistrationDependencies,
  ) {
    this.store = new ExternalStore(
      initialRegistrationState(target.participants, target.today),
    );
    this.operationId = new OperationId(dependencies.newOperationId);
  }

  /** @returns 現在の表示状態。金額と内容を含むので、Logへ出さない。 */
  readonly getSnapshot = (): ExpenseRegistrationViewState =>
    this.store.getSnapshot();
  /** @returns SSR中とHydration中の初期状態。 */
  readonly getServerSnapshot = (): ExpenseRegistrationViewState =>
    this.store.getServerSnapshot();
  /** @param listener 表示の更新先。 @returns 購読の解除。 */
  readonly subscribe = (listener: () => void): (() => void) =>
    this.store.subscribe(listener);

  private get state(): ExpenseRegistrationViewState {
    return this.store.getSnapshot();
  }

  private dispatch(event: ExpenseRegistrationEvent): void {
    const next = transition(this.state, event);
    if (next !== this.state) this.store.set(next);
  }

  /** @returns 画面を開いた後に日付が変わっていれば新しい日。利用者の時計が遅れていても、Serverが示した日より前にしない。 */
  private today(): string {
    const current = tokyoDateOf(this.dependencies.now());
    return current > this.target.today ? current : this.target.today;
  }

  /** @param patch 変わった入力欄の値。送信中、結果不明の間、参加者の取り直しの間は受け付けない。 */
  change(patch: Partial<ExpenseFormValues>): void {
    this.dispatch({ type: 'changed', patch });
  }

  /** 完了の後に、初期値の新しいFormへ戻す。 */
  restart(): void {
    this.dispatch({ type: 'restarted', today: this.today() });
  }

  /** 入力を検査して1回送る。結果不明の後の押下では、同じ内容と同じ操作IDで送り直す。 */
  async submit(): Promise<void> {
    if (this.state.phase === 'submitting') return;
    this.dispatch({ type: 'submitted', today: this.today() });
    const { phase, request, uncertain } = this.getSnapshot();
    if (phase !== 'submitting' || request === null) return;
    const { client, inspectSession } = this.dependencies;
    const { groupId } = this.target;
    const operationId = this.operationId.acquire();
    const result = await sendWithSession(inspectSession, async (csrfToken) => {
      const reason = await this.reasonNotToSend(uncertain);
      return reason === undefined
        ? client.register({ groupId, operationId, ...request }, csrfToken)
        : ({ status: 'stopped', reason } as const);
    });
    switch (result.status) {
      case 'authentication-required':
        this.stop('signed-out');
        return;
      case 'not-sent':
      case 'stopped':
        this.stop(result.reason);
        return;
      case 'rejected':
        this.stop('rejected');
        return;
      case 'unavailable':
        this.dispatch({ type: 'result-unknown' });
        return;
      case 'ok':
        this.operationId.discard();
        this.dispatch({ type: 'registered' });
        return;
      default:
        this.operationId.discard();
        this.dispatch({ type: 'refused', problem: result.status });
        if (result.status === 'conflict') await this.reload();
    }
  }

  /** 参加者を取り直す。取り直しに失敗した後の「もう一度確認する」でも使う。 */
  async reload(): Promise<void> {
    if (this.state.phase !== 'editing' || this.state.refresh === 'running')
      return;
    this.dispatch({ type: 'refreshing' });
    const group = await this.dependencies.client.loadGroup(this.target.groupId);
    if (group.status === 'unavailable')
      this.dispatch({ type: 'refresh-failed' });
    else if (group.status === 'authentication-required')
      this.stop('signed-out');
    else {
      const reason =
        group.status === 'ok' ? this.closedBy(group.value) : 'not-visible';
      if (reason !== undefined) this.stop(reason);
      else if (group.status === 'ok')
        this.dispatch({
          type: 'refreshed',
          participants: group.value.activeParticipants,
        });
    }
  }

  /** @returns 取り直したGroupに、この画面の本人が登録できない理由。登録できればundefined。 */
  private closedBy(group: ExpenseGroup): ClosedReason | undefined {
    if (actorOf(group.activeParticipants) !== actorOf(this.target.participants))
      return 'actor-changed';
    return group.lifecycle === 'ACTIVE' ? undefined : 'not-active';
  }

  /**
   * 送る直前に、画面を開いた本人のままかを確かめる。
   * APIは再送を本人ごとに照合するので、別のTabで利用者が替わった後の再試行は、別の人の新しい支出になりうる。
   * CSRF Tokenを得た後に確かめるので、この確認の後に替わればAPIがTokenの不一致で拒否する。
   */
  private async reasonNotToSend(
    uncertain: boolean,
  ): Promise<StopReason | undefined> {
    const group = await this.dependencies.client.loadGroup(this.target.groupId);
    switch (group.status) {
      case 'ok': {
        const reason = this.closedBy(group.value);
        // 結果不明の再試行は、Groupが活動中でなくなっていても、成立済みならその結果を得られる。
        return uncertain && reason === 'not-active' ? undefined : reason;
      }
      case 'not-found':
        return 'not-visible';
      case 'authentication-required':
        return 'signed-out';
      case 'unavailable':
        return 'session-unavailable';
    }
  }

  /** 実行されずに止まった。結果不明の操作なら操作IDを保ち、そうでなければ捨てる。 */
  private stop(reason: StopReason): void {
    this.dispatch({ type: 'stopped', reason });
    if (isUnsettled(this.state)) return;
    this.operationId.discard();
    if (this.state.phase === 'redirecting')
      this.dependencies.onAuthenticationRequired();
  }
}
