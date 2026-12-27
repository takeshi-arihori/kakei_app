import { ExternalStore } from '../../shared/lib/external-store';
import { OperationId } from '../../shared/lib/operation-id';
import type {
  AuthenticationResult,
  AuthenticationSession,
} from '../authentication/authentication-client';
import type { GroupOverviewClient } from './graphql/group-overview-client';
import type { GroupOverview } from './graphql/group-overview-response';
import {
  initialOwnerInvitationState,
  transition,
  type CancelOutcome,
  type OwnerInvitationEvent,
  type OwnerInvitationViewState,
} from './owner-invitation-state';
import { sendWithSession } from '../authentication/session-mutation';

/** Group概要画面が使う能力。画面組立だけが実体を渡し、Testは差し替える。 */
export interface OwnerInvitationDependencies {
  /** @returns 現在SessionのCSRF Token、または未認証・障害・上限超過。 */
  readonly inspectSession: () => Promise<
    AuthenticationResult<AuthenticationSession>
  >;
  /** 同一Origin`/graphql`への概要の取り直しと取消。 */
  readonly client: GroupOverviewClient;
  /** @returns 暗号学的乱数による小文字UUIDv4（`crypto.randomUUID()`）。 */
  readonly newOperationId: () => string;
  /** Server Componentから受け取った概要が古くなったことを伝える。同じ概要で表示し直すときは`revalidate`を呼ぶ。 */
  readonly onOutdated: () => void;
  /** ログイン画面へ移す。戻り先URLは渡さない。 */
  readonly onAuthenticationRequired: () => void;
}

/**
 * Ownerの招待取消と、その後の概要の取り直しを管理する局所Controller（#331 §9、#342 §2）。
 * 状態遷移は`transition`、操作IDの寿命は`OperationId`に任せ、ここでは通信と、追い越された取り直しの破棄だけを行う。
 */
export class OwnerInvitationController {
  private readonly store: ExternalStore<OwnerInvitationViewState>;
  private readonly operationId: OperationId;
  /** 送信と取り直しを始めるたびに進める。これより前に始めた取り直しの結果は捨てる。 */
  private generation = 0;

  /**
   * @param overview Server Componentが取得した概要。
   * @param dependencies Session確認・送信・乱数・遷移の能力。
   */
  constructor(
    overview: GroupOverview,
    private readonly dependencies: OwnerInvitationDependencies,
  ) {
    this.store = new ExternalStore(initialOwnerInvitationState(overview));
    this.operationId = new OperationId(dependencies.newOperationId);
  }

  /** @returns 秘密値と操作IDを含まない現在の表示状態。 */
  readonly getSnapshot = (): OwnerInvitationViewState =>
    this.store.getSnapshot();
  /** @returns SSR中とHydration中の初期状態。 */
  readonly getServerSnapshot = (): OwnerInvitationViewState =>
    this.store.getServerSnapshot();
  /** @param listener 表示の更新先。 @returns 購読の解除。 */
  readonly subscribe = (listener: () => void): (() => void) =>
    this.store.subscribe(listener);

  private get state(): OwnerInvitationViewState {
    return this.store.getSnapshot();
  }

  private dispatch(event: OwnerInvitationEvent): void {
    const next = transition(this.state, event);
    if (next !== this.state) this.store.set(next);
  }

  /** 進行中の操作を終え、ログイン画面へ移す。 */
  requireAuthentication(): void {
    this.operationId.discard();
    this.dispatch({ type: 'authentication-required' });
    this.dependencies.onAuthenticationRequired();
  }

  /** @param invitationId 一覧の行の招待。確認dialogを開く。まだ何も送らない。 */
  open(invitationId: string): void {
    this.dispatch({ type: 'cancel-opened', invitationId });
  }

  /** 確認dialogを閉じ、操作IDを捨てる。一度でも結果不明になっていれば、一覧で確かめられるよう概要を取り直す。 */
  async dismiss(): Promise<void> {
    const { dialog } = this.state;
    if (dialog === null || dialog.phase === 'submitting') return;
    this.operationId.discard();
    this.dispatch({ type: 'dismissed' });
    if (dialog.uncertain) await this.refresh();
  }

  /** 確認中の取消を1回送る。結果不明の後の押下では、同じ入力と同じ操作IDで送り直す。 */
  async submit(): Promise<void> {
    const { dialog } = this.state;
    if (dialog === null || dialog.phase === 'submitting') return;
    const { groupId, invitationId, expectedVersion } = dialog.target;
    const operationId = this.operationId.acquire();
    this.generation++;
    this.dispatch({ type: 'submitted' });
    const result = await sendWithSession(
      this.dependencies.inspectSession,
      (csrfToken) =>
        this.dependencies.client.cancelInvitation(
          { groupId, invitationId, expectedVersion, operationId },
          csrfToken,
        ),
    );
    switch (result.status) {
      case 'authentication-required':
        this.requireAuthentication();
        return;
      case 'not-sent':
        this.dispatch({ type: 'not-sent', reason: result.reason });
        return;
      case 'unavailable':
        this.dispatch({ type: 'result-unknown' });
        break;
      case 'ok':
        this.settle('canceled');
        break;
      case 'conflict':
      case 'not-found':
        this.settle(result.status);
        break;
      default:
        this.settle('rejected');
        // 実行されなかった確定Errorだけなら、概要は変わっていない。
        if (!dialog.uncertain) return;
    }
    await this.refresh();
  }

  /** 古いと分かっている概要で表示し直したときに、1回だけ取り直す。確認中・取り直し中・移動中は何もしない。 */
  async revalidate(): Promise<void> {
    const { dialog, refresh, redirecting } = this.state;
    if (dialog === null && refresh !== 'running' && !redirecting)
      await this.refresh();
  }

  private settle(outcome: CancelOutcome): void {
    this.operationId.discard();
    this.dispatch({ type: 'settled', outcome });
  }

  /** 前の取消の案内を消す。コード入力を始めるときに使う。 */
  clearNotice(): void {
    this.dispatch({ type: 'notice-cleared' });
  }

  /** 概要を1回だけ取り直す（#331 §9の4）。Pollingはしない。後から始めた取り直しがあれば、その結果を優先する。 */
  async refresh(): Promise<void> {
    const groupId = this.state.overview?.groupId;
    if (groupId === undefined || this.state.redirecting) return;
    const generation = ++this.generation;
    this.dependencies.onOutdated();
    this.dispatch({ type: 'refresh-started' });
    const result = await this.dependencies.client.load(groupId);
    if (generation !== this.generation) return;
    if (result.status === 'ok')
      this.dispatch({ type: 'refreshed', overview: result.value });
    else if (result.status === 'authentication-required')
      this.requireAuthentication();
    else if (
      result.status === 'not-found' ||
      result.status === 'invalid-input'
    ) {
      this.operationId.discard();
      this.dispatch({ type: 'group-gone' });
    } else this.dispatch({ type: 'refresh-failed' });
  }
}
