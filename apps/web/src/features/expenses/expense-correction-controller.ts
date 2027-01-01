import { ExternalStore } from '../../shared/lib/external-store';
import { OperationId } from '../../shared/lib/operation-id';
import type {
  AuthenticationResult,
  AuthenticationSession,
} from '../authentication/authentication-client';
import { sendWithSession } from '../authentication/session-mutation';
import {
  initialCorrectionState,
  transition,
  type CorrectionOutdatedReason,
  type CorrectionStopReason,
  type ExpenseCorrectionEvent,
  type ExpenseCorrectionViewState,
} from './expense-correction-state';
import type { ExpenseCorrectionClient } from './graphql/correct-expense-client';
import type { GroupExpensePageData } from './graphql/group-expenses-response';
import type { CorrectionFormValues } from './schemas/correction-input';
import { tokyoDateOf } from './schemas/expense-input';

/** Server Componentが確かめた、訂正画面を開いた時点の値。 */
export interface ExpenseCorrectionTarget {
  /** 支出のあるGroup。 */
  readonly groupId: string;
  /** 訂正する支出。 */
  readonly expenseId: string;
  /** 訂正できると確かめた支出と、現在の参加者。 */
  readonly data: GroupExpensePageData;
  /** Asia/Tokyoの今日。 */
  readonly today: string;
}

/** 訂正画面が使う能力。画面組立だけが実体を渡し、Testは差し替える。 */
export interface ExpenseCorrectionDependencies {
  /** @returns 現在SessionのCSRF Token、または未認証・障害・上限超過。 */
  readonly inspectSession: () => Promise<
    AuthenticationResult<AuthenticationSession>
  >;
  /** 同一Origin`/graphql`への訂正と、最新の読み直し。 */
  readonly client: ExpenseCorrectionClient;
  /** @returns 暗号学的乱数による小文字UUIDv4（`crypto.randomUUID()`）。 */
  readonly newOperationId: () => string;
  /** @returns 発生日の上限に使う現在時刻。 */
  readonly now: () => Date;
  /** ログイン画面へ移す。戻り先URLは渡さない。 */
  readonly onAuthenticationRequired: () => void;
}

/**
 * 支出の訂正を管理する局所Controller（ADR `manual-expense-correction-and-cancellation` §2・§5・§8、#342 §2）。
 * 入力の検査と状態遷移は`transition`、操作IDの寿命は`OperationId`に任せ、ここでは通信の順と結果の対応だけを決める。
 * 版の照合で二重に適用されないので、登録と違い、結果不明の間もやめられる。
 */
export class ExpenseCorrectionController {
  private readonly store: ExternalStore<ExpenseCorrectionViewState>;
  private readonly operationId: OperationId;

  /**
   * @param target 訂正する支出と、画面を開いた時点の内容。
   * @param dependencies Session確認・送信・乱数・時計・遷移の能力。
   */
  constructor(
    private readonly target: ExpenseCorrectionTarget,
    private readonly dependencies: ExpenseCorrectionDependencies,
  ) {
    this.store = new ExternalStore(
      initialCorrectionState(target.data, target.today),
    );
    this.operationId = new OperationId(dependencies.newOperationId);
  }

  /** @returns 現在の表示状態。金額・内容・理由を含むので、Logへ出さない。 */
  readonly getSnapshot = (): ExpenseCorrectionViewState =>
    this.store.getSnapshot();
  /** @returns SSR中とHydration中の初期状態。 */
  readonly getServerSnapshot = (): ExpenseCorrectionViewState =>
    this.store.getServerSnapshot();
  /** @param listener 表示の更新先。 @returns 購読の解除。 */
  readonly subscribe = (listener: () => void): (() => void) =>
    this.store.subscribe(listener);

  private dispatch(event: ExpenseCorrectionEvent): void {
    const state = this.getSnapshot();
    const next = transition(state, event);
    if (next !== state) this.store.set(next);
  }

  /** @returns 画面を開いた後に日付が変わっていれば新しい日。利用者の時計が遅れていても、Serverが示した日より前にしない。 */
  private today(): string {
    const current = tokyoDateOf(this.dependencies.now());
    return current > this.target.today ? current : this.target.today;
  }

  /** @param patch 変わった入力欄の値。送信中、結果不明の間、最新を読み直すまでは受け付けない。 */
  change(patch: Partial<CorrectionFormValues>): void {
    this.dispatch({ type: 'changed', patch });
  }

  /** 入力を検査して1回送る。結果不明の後の押下では、同じ内容と同じ操作IDで送り直す。 */
  async submit(): Promise<void> {
    if (this.getSnapshot().phase === 'submitting') return;
    this.dispatch({ type: 'submitted', today: this.today() });
    const { phase, request } = this.getSnapshot();
    if (phase !== 'submitting' || request === null) return;
    const { groupId, expenseId } = this.target;
    const operationId = this.operationId.acquire();
    const result = await sendWithSession(
      this.dependencies.inspectSession,
      (csrfToken) =>
        this.dependencies.client.correct(
          { groupId, expenseId, operationId, ...request },
          csrfToken,
        ),
    );
    switch (result.status) {
      case 'not-sent':
        this.stop(result.reason);
        return;
      case 'rejected':
        this.stop('rejected');
        return;
      case 'unavailable':
        this.dispatch({ type: 'result-unknown' });
        return;
      case 'authentication-required':
        this.signIn();
        return;
      case 'ok':
        this.operationId.discard();
        this.dispatch({ type: 'corrected' });
        return;
      case 'invalid-input':
        this.operationId.discard();
        this.dispatch({ type: 'invalid-input' });
        return;
      default:
        await this.startOver(result.status);
    }
  }

  /** 結果不明のまま操作をやめ、最新を読み直す（Cancel）。訂正されていたかは、読み直した内容と履歴で確かめてもらう。 */
  abandon(): void {
    if (this.getSnapshot().phase === 'retry')
      void this.startOver('maybe-corrected');
  }

  /** 読み直しに失敗した後の「もう一度確認する」。 */
  async reload(): Promise<void> {
    if (this.getSnapshot().refresh !== 'failed') return;
    this.dispatch({ type: 'refreshing' });
    await this.load();
  }

  /** 操作IDを捨て、最新の内容から入力し直せるようにする。 */
  private async startOver(reason: CorrectionOutdatedReason): Promise<void> {
    this.operationId.discard();
    this.dispatch({ type: 'outdated', reason });
    await this.load();
  }

  private async load(): Promise<void> {
    const { groupId, expenseId } = this.target;
    const latest = await this.dependencies.client.loadLatest(
      groupId,
      expenseId,
    );
    switch (latest.status) {
      case 'ok':
        this.dispatch({ type: 'refreshed', data: latest.value });
        return;
      case 'not-found':
        this.dispatch({ type: 'not-visible' });
        return;
      case 'unavailable':
        this.dispatch({ type: 'refresh-failed' });
        return;
      case 'authentication-required':
        this.signIn();
    }
  }

  /** 実行されずに止まった。結果不明の操作なら操作IDを保ち、そうでなければ捨てる。 */
  private stop(reason: CorrectionStopReason): void {
    this.dispatch({ type: 'stopped', reason });
    if (!this.getSnapshot().uncertain) this.operationId.discard();
  }

  private signIn(): void {
    this.operationId.discard();
    this.dispatch({ type: 'authentication-required' });
    this.dependencies.onAuthenticationRequired();
  }
}
