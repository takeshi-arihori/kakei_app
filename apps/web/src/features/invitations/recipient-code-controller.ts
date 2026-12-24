import { ExternalStore } from '../../shared/lib/external-store';
import type {
  AuthenticationResult,
  AuthenticationSession,
} from '../authentication/authentication-client';
import type { RecipientCodeClient } from './graphql/recipient-code-client';
import type { RecipientCodeStatus } from './graphql/recipient-code-response';
import {
  concealDisplay,
  initialRecipientCodeState,
  transition,
  type RecipientCodeEvent,
  type RecipientCodeViewState,
} from './recipient-code-state';

/** `/auth/session`の非延長inspect結果。MutationのCSRF Tokenを得るためだけに使う。 */
export type SessionInspection = AuthenticationResult<AuthenticationSession>;

/** 招待コード画面が使う能力。画面組立だけが実体を渡し、Testは差し替える。 */
export interface RecipientCodeDependencies {
  /** @returns 現在SessionのCSRF Token、または未認証・障害・上限超過。 */
  readonly inspectSession: () => Promise<SessionInspection>;
  /** 同一Origin`/graphql`への3操作。 */
  readonly client: RecipientCodeClient;
  /** 原値をClipboardへ書く。「コピー」の押下でだけ呼ぶ。失敗はrejectで返す。 */
  readonly writeClipboard: (text: string) => Promise<void>;
  /** @returns 期限のTimerの基準にする現在時刻（epoch milliseconds）。 */
  readonly now: () => number;
  /**
   * 1回だけのTimerを置く。Pollingには使わない。
   * @param delay 0以上のmilliseconds。
   * @param callback 到達時の処理。
   * @returns Timerの取消。
   */
  readonly schedule: (delay: number, callback: () => void) => () => void;
  /** ログイン画面へ移す。戻り先URLは渡さない。 */
  readonly onAuthenticationRequired: () => void;
}

/**
 * 招待コードの発行・表示・コピー・取消と、古い表示の消去を管理する局所Controller（#246 §9、#342 §2）。
 * 状態遷移は`transition`に任せ、ここでは通信・Timer・Clipboard・古い確認結果の破棄だけを行う。
 * 発行と取消は`operationId`を持たないので、冪等Mutationの共通部品は使わない。
 */
export class RecipientCodeController {
  private readonly store: ExternalStore<RecipientCodeViewState>;
  /** 発行・取消を始めるたびに進める。これより前に始めた状態確認の結果は捨てる。 */
  private generation = 0;
  private refreshing = false;
  /** 画面に付いている間だけ原値を持ち、期限のTimerを置く。 */
  private attached = false;
  private expiry: Readonly<{ key: string; cancel: () => void }> | undefined;

  /**
   * @param initial Server Componentが取得した状態。Recordがなければnull。
   * @param dependencies Session確認・送信・Clipboard・Timer・遷移の能力。
   */
  constructor(
    initial: RecipientCodeStatus | null,
    private readonly dependencies: RecipientCodeDependencies,
  ) {
    this.store = new ExternalStore(initialRecipientCodeState(initial));
  }

  /** @returns 現在の表示状態。表示中の原値を含むので、Viewへ渡す以外に使わない。 */
  readonly getSnapshot = (): RecipientCodeViewState => this.store.getSnapshot();
  /** @returns SSR中とHydration中の、原値を持たない初期状態。 */
  readonly getServerSnapshot = (): RecipientCodeViewState =>
    this.store.getServerSnapshot();
  /** @param listener 表示の更新先。 @returns 購読の解除。 */
  readonly subscribe = (listener: () => void): (() => void) =>
    this.store.subscribe(listener);

  private get state(): RecipientCodeViewState {
    return this.store.getSnapshot();
  }

  private dispatch(event: RecipientCodeEvent): void {
    const next = transition(this.state, event);
    // 画面から外れた後（unmount・bfcache）に届いた発行結果は、原値も発行の案内も持たずに保つ。
    const kept =
      this.attached || next.display.kind !== 'shown'
        ? next
        : {
            ...next,
            display: concealDisplay(next.display),
            notice: 'none' as const,
          };
    if (kept !== this.state) this.store.set(kept);
    this.syncExpiry();
  }

  private syncExpiry(): void {
    const { display } = this.state;
    const target =
      this.attached && (display.kind === 'shown' || display.kind === 'issued')
        ? display
        : undefined;
    const key = target && `${target.codeId}/${target.expiresAt}`;
    if (key === this.expiry?.key) return;
    this.expiry?.cancel();
    this.expiry = undefined;
    if (target === undefined || key === undefined) return;
    const delay = Math.max(
      0,
      Date.parse(target.expiresAt) - this.dependencies.now(),
    );
    this.expiry = {
      key,
      cancel: this.dependencies.schedule(delay, () =>
        this.dispatch({ type: 'expired', codeId: target.codeId }),
      ),
    };
  }

  private redirect(): void {
    this.dispatch({ type: 'authentication-required' });
    this.dependencies.onAuthenticationRequired();
  }

  /** @returns MutationのCSRF Token。得られなければ状態へ反映してundefined（Mutationは送らない）。 */
  private async csrfToken(): Promise<string | undefined> {
    const session = await this.dependencies.inspectSession();
    if (session.status === 'ok') return session.value.csrfToken;
    if (session.status === 'required') this.redirect();
    else
      this.dispatch({
        type: 'failed',
        reason:
          session.status === 'limited' ? 'rate-limited' : 'session-unavailable',
      });
    return undefined;
  }

  /** 画面に付ける。期限のTimerを置く。Reactの開発時の再実行やbfcacheからの復帰（`pageshow`）で外した後にも、もう一度呼んでよい。 */
  attach(): void {
    this.attached = true;
    this.syncExpiry();
  }

  /** 画面から外す（unmount・`pagehide`）。原値を消してTimerを止める。付け直すまでは状態確認をせず、届いた発行結果も原値なしで持つ。 */
  detach(): void {
    this.attached = false;
    this.dispatch({ type: 'concealed' });
  }

  /** 発行・明示の再発行を1回送る。結果不明では再送せず、状態確認を1回だけ行う（#246 §9）。 */
  async issue(): Promise<void> {
    if (this.state.phase !== 'idle') return;
    this.generation++;
    this.dispatch({ type: 'issue-requested' });
    const csrfToken = await this.csrfToken();
    if (csrfToken === undefined) return;
    const result = await this.dependencies.client.issue(csrfToken);
    if (result.status === 'ok')
      this.dispatch({ type: 'issue-succeeded', issued: result.value });
    else if (result.status === 'authentication-required') this.redirect();
    else if (result.status !== 'unavailable')
      this.dispatch({ type: 'failed', reason: result.status });
    else {
      this.dispatch({ type: 'issue-unknown' });
      const checked = await this.dependencies.client.inspect();
      if (checked.status === 'ok')
        this.dispatch({ type: 'issue-confirmed', status: checked.value });
      else if (checked.status === 'authentication-required') this.redirect();
      else this.dispatch({ type: 'issue-unconfirmed' });
    }
  }

  /** 表示中または発行済みのコードを取り消す。結果不明なら次の押下で同じ`codeId`を送る。 */
  async revoke(): Promise<void> {
    const { display, phase } = this.state;
    if (
      phase !== 'idle' ||
      (display.kind !== 'shown' && display.kind !== 'issued')
    )
      return;
    const { codeId } = display;
    this.generation++;
    this.dispatch({ type: 'revoke-requested' });
    const csrfToken = await this.csrfToken();
    if (csrfToken === undefined) return;
    const result = await this.dependencies.client.revoke(codeId, csrfToken);
    if (result.status === 'ok')
      this.dispatch({ type: 'revoke-succeeded', status: result.value });
    else if (result.status === 'authentication-required') this.redirect();
    else if (result.status === 'unavailable')
      this.dispatch({ type: 'revoke-unknown' });
    else this.dispatch({ type: 'failed', reason: result.status });
  }

  /** 表示中の原値を、押下のときだけClipboardへ書く（#246 §9）。 */
  async copy(): Promise<void> {
    const { display } = this.state;
    if (display.kind !== 'shown') return;
    try {
      await this.dependencies.writeClipboard(display.code);
      this.dispatch({ type: 'copied' });
    } catch {
      this.dispatch({ type: 'copy-failed' });
    }
  }

  /**
   * focus・visibilitychange・bfcacheからの復帰（`pageshow`）で状態を確認し、古い表示を消す。Pollingはしない。
   * 実行中の確認は1つにまとめ、発行・取消より前に始めた確認の結果は捨てる。失敗では表示を変えない（未認証だけログインへ）。
   */
  async refresh(): Promise<void> {
    if (this.refreshing || !this.attached || this.state.phase !== 'idle')
      return;
    this.refreshing = true;
    const generation = this.generation;
    try {
      const result = await this.dependencies.client.inspect();
      if (generation !== this.generation || this.state.phase !== 'idle') return;
      if (result.status === 'ok')
        this.dispatch({ type: 'refreshed', status: result.value });
      else if (result.status === 'authentication-required') this.redirect();
    } finally {
      this.refreshing = false;
    }
  }
}
