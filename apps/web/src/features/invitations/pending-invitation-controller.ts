import { ExternalStore } from '../../shared/lib/external-store';
import { OperationId } from '../../shared/lib/operation-id';
import type {
  AuthenticationResult,
  AuthenticationSession,
} from '../authentication/authentication-client';
import { sendWithSession } from '../authentication/session-mutation';
import type { PendingInvitationClient } from './graphql/pending-invitation-client';
import type {
  MyPendingInvitationList,
  PendingInvitationResult,
} from './graphql/pending-invitation-response';
import {
  initialPendingInvitationState,
  refreshFailure,
  transition,
  type AcceptOutcome,
  type PendingInvitationEvent,
  type PendingInvitationViewState,
} from './pending-invitation-state';

/** 「届いている招待」が使う能力。画面組立だけが実体を渡し、Testは差し替える。 */
export interface PendingInvitationDependencies {
  /** @returns 現在SessionのCSRF Token、または未認証・障害・上限超過。 */
  readonly inspectSession: () => Promise<
    AuthenticationResult<AuthenticationSession>
  >;
  /** 同一Origin`/graphql`への一覧の取り直しと受諾。 */
  readonly client: PendingInvitationClient;
  /** @returns 暗号学的乱数による小文字UUIDv4（`crypto.randomUUID()`）。 */
  readonly newOperationId: () => string;
  /** Server Componentから受け取った一覧が古くなることを、受諾を送る前と取り直す前に伝える。同じ一覧で表示し直すときは`revalidate`を呼ぶ。 */
  readonly onOutdated: () => void;
  /** ログイン画面へ移す。戻り先URLは渡さない。 */
  readonly onAuthenticationRequired: () => void;
}

/**
 * 宛先本人の受諾と、一覧の取り直しを管理する局所Controller（#246 §9、#342 §2）。
 * 状態遷移は`transition`、操作IDの寿命は`OperationId`に任せ、ここでは通信と、追い越された取り直しの破棄だけを行う。
 */
export class PendingInvitationController {
  private readonly store: ExternalStore<PendingInvitationViewState>;
  private readonly operationId: OperationId;
  /** 送信と取り直しを始めるたびに進める。これより前に始めた取り直しの結果は捨てる。 */
  private generation = 0;

  /**
   * @param initial Server Componentの取得結果。
   * @param dependencies Session確認・送信・乱数・遷移の能力。
   */
  constructor(
    initial: PendingInvitationResult<MyPendingInvitationList>,
    private readonly dependencies: PendingInvitationDependencies,
  ) {
    this.store = new ExternalStore(initialPendingInvitationState(initial));
    this.operationId = new OperationId(dependencies.newOperationId);
  }

  /** @returns 秘密値と操作IDを含まない現在の表示状態。 */
  readonly getSnapshot = (): PendingInvitationViewState =>
    this.store.getSnapshot();
  /** @returns SSR中とHydration中の初期状態。 */
  readonly getServerSnapshot = (): PendingInvitationViewState =>
    this.store.getServerSnapshot();
  /** @param listener 表示の更新先。 @returns 購読の解除。 */
  readonly subscribe = (listener: () => void): (() => void) =>
    this.store.subscribe(listener);

  private get state(): PendingInvitationViewState {
    return this.store.getSnapshot();
  }

  private dispatch(event: PendingInvitationEvent): void {
    const next = transition(this.state, event);
    if (next !== this.state) this.store.set(next);
  }

  private requireAuthentication(): void {
    this.operationId.discard();
    this.dispatch({ type: 'authentication-required' });
    this.dependencies.onAuthenticationRequired();
  }

  /** @param invitationId 一覧の行の招待。確認dialogを開く。まだ何も送らない。 */
  open(invitationId: string): void {
    this.dispatch({ type: 'accept-opened', invitationId });
  }

  /** 確認dialogを閉じ、操作IDを捨てる。一度でも結果不明になっていれば、一覧を取り直す。 */
  async dismiss(): Promise<void> {
    const { dialog } = this.state;
    if (dialog === null || dialog.phase === 'submitting') return;
    this.operationId.discard();
    this.dispatch({ type: 'dismissed' });
    if (dialog.uncertain) await this.refresh();
  }

  /** 確認中の受諾を1回送る。確定しなかった後の押下では、同じ入力と同じ操作IDで送り直す。 */
  async submit(): Promise<void> {
    const { dialog } = this.state;
    if (dialog === null || dialog.phase === 'submitting') return;
    const operationId = this.operationId.acquire();
    this.generation++;
    this.dispatch({ type: 'submitted' });
    const result = await sendWithSession(
      this.dependencies.inspectSession,
      (csrfToken) => {
        // 応答を待つ間に画面を離れて戻っても、参加した招待を残さない。
        this.dependencies.onOutdated();
        return this.dependencies.client.accept(
          { ...dialog.target, operationId },
          csrfToken,
        );
      },
    );
    switch (result.status) {
      case 'authentication-required':
        this.requireAuthentication();
        return;
      case 'not-sent':
        this.dispatch({ type: 'not-sent', reason: result.reason });
        return;
      case 'rate-limited':
        // 予約の超過では実行されない。操作IDを保ち、待ってから同じ操作として送れる（#246 §7）。
        this.dispatch({ type: 'not-sent', reason: 'rate-limited' });
        return;
      case 'unavailable':
        this.dispatch({ type: 'result-unknown' });
        break;
      case 'ok':
        this.settle('accepted');
        break;
      case 'conflict':
      case 'not-found':
        this.settle(result.status);
        break;
      case 'rejected':
        this.settle('rejected');
        // 実行されなかった確定Errorだけなら、一覧は変わっていない。
        if (!dialog.uncertain) return;
    }
    await this.refresh();
  }

  /** 利用者の「一覧を更新」。確認中・取り直し中・移動中は何もしない。 */
  async reload(): Promise<void> {
    if (!this.idle) return;
    this.dispatch({ type: 'reload-requested' });
    await this.refresh();
  }

  /** 古いと分かっている一覧で表示し直したときに、1回だけ取り直す。確認中・取り直し中・移動中は何もしない。 */
  async revalidate(): Promise<void> {
    if (this.idle) await this.refresh();
  }

  private get idle(): boolean {
    const { dialog, refresh, redirecting } = this.state;
    return dialog === null && refresh !== 'running' && !redirecting;
  }

  private settle(outcome: AcceptOutcome): void {
    this.operationId.discard();
    this.dispatch({ type: 'settled', outcome });
  }

  /** 一覧を1回だけ取り直す。Pollingはしない。後から始めた送信か取り直しがあれば、その結果を優先する。 */
  private async refresh(): Promise<void> {
    const generation = ++this.generation;
    this.dependencies.onOutdated();
    this.dispatch({ type: 'refresh-started' });
    const result = await this.dependencies.client.load();
    if (generation !== this.generation) return;
    if (result.status === 'ok')
      this.dispatch({ type: 'refreshed', list: result.value });
    else if (result.status === 'authentication-required')
      this.requireAuthentication();
    else
      this.dispatch({
        type: 'refresh-failed',
        reason: refreshFailure(result.status),
      });
  }
}
