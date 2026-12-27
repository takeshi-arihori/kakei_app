import { ExternalStore } from '../../shared/lib/external-store';
import { OperationId } from '../../shared/lib/operation-id';
import type {
  AuthenticationResult,
  AuthenticationSession,
} from '../authentication/authentication-client';
import {
  initialCodeEntryState,
  transition,
  type CodeEntryEvent,
  type CodeEntryViewState,
} from './code-entry-state';
import type { CreateInvitationClient } from './graphql/create-invitation-client';
import type { OwnerInvitationViewState } from './owner-invitation-state';
import {
  sendWithSession,
  type NotSentReason,
} from '../authentication/session-mutation';

/** 同じ画面の概要。期待版の取得元で、取り直しと画面の移動も任せる。`OwnerInvitationController`が満たす。 */
export interface OverviewAccess {
  /** @returns 最後に取得できた概要と、取り直しの状態。 */
  getSnapshot(): Pick<
    OwnerInvitationViewState,
    'overview' | 'refresh' | 'redirecting'
  >;
  /** 概要を1回だけ取り直す。失敗は`getSnapshot`の`refresh`に表れる。 */
  refresh(): Promise<void>;
  /** 前の取消の案内を消す。 */
  clearNotice(): void;
  /** ログイン画面へ移す。 */
  requireAuthentication(): void;
}

/** コード入力が使う能力。画面組立だけが実体を渡し、Testは差し替える。 */
export interface CodeEntryDependencies {
  /** @returns 現在SessionのCSRF Token、または未認証・障害・上限超過。 */
  readonly inspectSession: () => Promise<
    AuthenticationResult<AuthenticationSession>
  >;
  /** 同一Origin`/graphql`へのコード入力。 */
  readonly client: CreateInvitationClient;
  /** @returns 暗号学的乱数による小文字UUIDv4（`crypto.randomUUID()`）。 */
  readonly newOperationId: () => string;
  /** 同じ画面の概要。 */
  readonly overview: OverviewAccess;
}

/**
 * Ownerのコード入力を管理する局所Controller（#246 §9、#331 §7・§9、#342 §2・§5）。
 * 入力の検証と状態遷移は`transition`、操作IDの寿命は`OperationId`に任せ、ここでは通信と、離れた画面へ届いた結果の破棄だけを行う。
 * 入力されたコードはmemoryの表示状態にだけ置き、成功・終了・画面離脱で消す。
 */
export class CodeEntryController {
  private readonly store = new ExternalStore<CodeEntryViewState>(
    initialCodeEntryState,
  );
  private readonly operationId: OperationId;
  /** 画面を離れるたびに進める。これより前に送った操作の結果は捨てる。 */
  private generation = 0;

  /** @param dependencies Session確認・送信・乱数・概要の能力。 */
  constructor(private readonly dependencies: CodeEntryDependencies) {
    this.operationId = new OperationId(dependencies.newOperationId);
  }

  /** @returns 現在の表示状態。入力中だけコードを含むので、Logへ出さない。 */
  readonly getSnapshot = (): CodeEntryViewState => this.store.getSnapshot();
  /** @returns SSR中とHydration中の初期状態。 */
  readonly getServerSnapshot = (): CodeEntryViewState =>
    this.store.getServerSnapshot();
  /** @param listener 表示の更新先。 @returns 購読の解除。 */
  readonly subscribe = (listener: () => void): (() => void) =>
    this.store.subscribe(listener);

  private get state(): CodeEntryViewState {
    return this.store.getSnapshot();
  }

  private dispatch(event: CodeEntryEvent): void {
    const next = transition(this.state, event);
    if (next !== this.state) this.store.set(next);
  }

  /** dialogを開き、期待版に使う概要を取り直す。まだ何も送らない。 */
  async open(): Promise<void> {
    const { overview } = this.dependencies;
    if (this.state.dialog !== null || overview.getSnapshot().redirecting)
      return;
    overview.clearNotice();
    this.dispatch({ type: 'opened' });
    await this.reload();
  }

  /** @param code 入力欄の値。結果不明の間は受け付けない。 */
  change(code: string): void {
    this.dispatch({ type: 'changed', code });
  }

  /** 前の案内を消す。同じ画面で取消を始めるときに使う。 */
  clearNotice(): void {
    this.dispatch({ type: 'notice-cleared' });
  }

  /** 概要を取り直し、招待できなくなっていればdialogを閉じる。取り直しに失敗した後の「もう一度確認する」でも使う。 */
  async reload(): Promise<void> {
    const { overview } = this.dependencies;
    await overview.refresh();
    const current = overview.getSnapshot();
    if (current.overview === null || current.redirecting) this.detach();
    else if (current.overview.pendingInvitations === null)
      this.dispatch({ type: 'not-invitable' });
  }

  /** 結果不明なら操作IDを捨てて編集へ戻し、一覧で確かめられるよう概要を取り直す。それ以外はコードを消して閉じる。 */
  async dismiss(): Promise<void> {
    const phase = this.state.dialog?.phase;
    if (phase === undefined || phase === 'submitting') return;
    this.operationId.discard();
    this.dispatch({ type: 'dismissed' });
    if (phase === 'retry') await this.reload();
  }

  /** 画面から外す（unmount・`pagehide`・ログイン画面への移動・Groupの非表示）。コードと操作IDを消し、後から届く結果を捨てる。 */
  detach(): void {
    this.generation++;
    this.operationId.discard();
    this.dispatch({ type: 'concealed' });
  }

  /** 入力を検証して1回送る。結果不明の後の押下では、同じ入力と同じ操作IDで送り直す。 */
  async submit(): Promise<void> {
    const started = this.begin();
    if (started === undefined) return;
    const { request, uncertain } = started;
    const { client, inspectSession, overview } = this.dependencies;
    const operationId = this.operationId.acquire();
    const generation = this.generation;
    const left = () => generation !== this.generation;
    const result = await sendWithSession(inspectSession, async (csrfToken) =>
      left()
        ? ({ status: 'abandoned' } as const)
        : client.createInvitation({ ...request, operationId }, csrfToken),
    );
    if (left() || result.status === 'abandoned') return;
    switch (result.status) {
      case 'authentication-required':
        // この送信は実行されていない。前の送信が結果不明でなければ、可能性の案内を残さない。
        this.stop('session-unavailable');
        this.detach();
        overview.requireAuthentication();
        return;
      case 'not-sent':
        this.stop(result.reason);
        return;
      case 'rate-limited':
        this.stop('rate-limited');
        return;
      case 'unavailable':
        this.dispatch({ type: 'result-unknown' });
        break;
      case 'ok':
        this.operationId.discard();
        this.dispatch({
          type: 'invited',
          invitationId: result.value.invitationId,
        });
        break;
      default: {
        this.operationId.discard();
        this.dispatch({
          type: 'refused',
          problem:
            result.status === 'operation-mismatch' ? 'rejected' : result.status,
        });
        // 一度も届いていない操作が拒否されただけなら、概要は変わっていない。
        if (
          !uncertain &&
          result.status !== 'conflict' &&
          result.status !== 'not-found'
        )
          return;
      }
    }
    await this.reload();
  }

  /** 送信中へ進める。入力の誤り、送信中、新しい操作で概要が最新でないときはundefined。 */
  private begin() {
    const { dialog } = this.state;
    if (dialog === null || dialog.phase === 'done') return undefined;
    const { overview, refresh, redirecting } =
      this.dependencies.overview.getSnapshot();
    if (dialog.phase === 'submitting' || overview === null) return undefined;
    // 新しい操作の期待版は、取り直しが済んだ概要から取る。再試行は最初の値を使うので待たない。
    if (redirecting || (dialog.phase === 'editing' && refresh !== 'idle'))
      return undefined;
    this.dispatch({
      type: 'submitted',
      groupId: overview.groupId,
      expectedVersion: overview.version,
    });
    const next = this.state.dialog;
    return next?.phase === 'submitting' && next.request !== null
      ? { request: next.request, uncertain: next.uncertain }
      : undefined;
  }

  /** 実行されずに止まった。結果不明の操作なら操作IDを保ち、そうでなければ捨てる。 */
  private stop(reason: NotSentReason): void {
    this.dispatch({ type: 'not-sent', reason });
    if (this.state.dialog?.phase === 'editing') this.operationId.discard();
  }
}
