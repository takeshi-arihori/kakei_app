import { ExternalStore } from '../../shared/lib/external-store';
import { OperationId } from '../../shared/lib/operation-id';
import type {
  AuthenticationResult,
  AuthenticationSession,
} from '../authentication/authentication-client';
import { sendWithSession } from '../authentication/session-mutation';
import {
  initialCancellationState,
  transition,
  type ExpenseCancellationEvent,
  type ExpenseCancellationViewState,
} from './expense-cancellation-state';
import type { ExpenseCancellationClient } from './graphql/cancel-expense-client';
import { readOptionalText } from './schemas/expense-input';

/** 取消が使う能力。画面組立だけが実体を渡し、Testは差し替える。 */
export interface ExpenseCancellationDependencies {
  /** @returns 現在SessionのCSRF Token、または未認証・障害・上限超過。 */
  readonly inspectSession: () => Promise<
    AuthenticationResult<AuthenticationSession>
  >;
  /** 同一Origin`/graphql`への取消。 */
  readonly client: ExpenseCancellationClient;
  /** @returns 暗号学的乱数による小文字UUIDv4（`crypto.randomUUID()`）。 */
  readonly newOperationId: () => string;
  /** 表示中の詳細が古い可能性があるので、最新を読み直す。 */
  readonly onOutdated: () => void;
  /** ログイン画面へ移す。戻り先URLは渡さない。 */
  readonly onAuthenticationRequired: () => void;
}

/**
 * 支出の取消を管理する局所Controller（ADR `manual-expense-correction-and-cancellation` §5・§8、#342 §2）。
 * 状態遷移は`transition`、操作IDの寿命は`OperationId`に任せ、ここでは通信と、読み直しの時機だけを決める。
 * 版の照合で二重に適用されないので、登録と違い、結果不明の間もやめられる。
 */
export class ExpenseCancellationController {
  private readonly store = new ExternalStore(initialCancellationState);
  private readonly operationId: OperationId;

  /**
   * @param target 対象のGroupと支出。
   * @param dependencies Session確認・送信・乱数・読み直し・遷移の能力。
   */
  constructor(
    private readonly target: Readonly<{
      /** 支出のあるGroup。 */ groupId: string;
      /** 取り消す支出。 */ expenseId: string;
    }>,
    private readonly dependencies: ExpenseCancellationDependencies,
  ) {
    this.operationId = new OperationId(dependencies.newOperationId);
  }

  /** @returns 現在の表示状態。理由を含むので、Logへ出さない。 */
  readonly getSnapshot = (): ExpenseCancellationViewState =>
    this.store.getSnapshot();
  /** @returns SSR中とHydration中の初期状態。 */
  readonly getServerSnapshot = (): ExpenseCancellationViewState =>
    this.store.getServerSnapshot();
  /** @param listener 表示の更新先。 @returns 購読の解除。 */
  readonly subscribe = (listener: () => void): (() => void) =>
    this.store.subscribe(listener);

  private dispatch(event: ExpenseCancellationEvent): void {
    const state = this.getSnapshot();
    const next = transition(state, event);
    if (next !== state) this.store.set(next);
  }

  /** @param expectedVersion 画面が見ている版。確認dialogを開く。まだ何も送らない。 */
  open(expectedVersion: number): void {
    this.dispatch({ type: 'opened', expectedVersion });
  }

  /** @param reason 理由の入力欄の値。送信中と、結果不明の間は受け付けない。 */
  change(reason: string): void {
    this.dispatch({ type: 'reason-changed', reason });
  }

  /** 確認を閉じ、操作IDを捨てる。一度でも結果不明になっていれば、詳細で確かめられるよう読み直す。 */
  dismiss(): void {
    const { dialog } = this.getSnapshot();
    if (dialog === null || dialog.phase === 'submitting') return;
    this.operationId.discard();
    this.dispatch({ type: 'dismissed' });
    if (dialog.uncertain) this.dependencies.onOutdated();
  }

  /** 理由を検査して1回送る。結果不明の後の押下では、同じ入力と同じ操作IDで送り直す。 */
  async submit(): Promise<void> {
    if (this.getSnapshot().dialog?.phase === 'submitting') return;
    this.dispatch({ type: 'submitted' });
    const { dialog } = this.getSnapshot();
    if (dialog?.phase !== 'submitting') return;
    const input = {
      ...this.target,
      operationId: this.operationId.acquire(),
      expectedVersion: dialog.expectedVersion,
      reason: readOptionalText(dialog.reason).text,
    };
    const result = await sendWithSession(
      this.dependencies.inspectSession,
      (csrfToken) => this.dependencies.client.cancel(input, csrfToken),
    );
    switch (result.status) {
      case 'not-sent':
        this.dispatch({ type: 'not-sent', reason: result.reason });
        return;
      case 'unavailable':
        this.dispatch({ type: 'result-unknown' });
        return;
      case 'authentication-required':
        this.operationId.discard();
        this.dispatch({ type: 'authentication-required' });
        this.dependencies.onAuthenticationRequired();
        return;
      default:
        this.operationId.discard();
        this.dispatch({
          type: 'settled',
          outcome: result.status === 'ok' ? 'cancelled' : result.status,
        });
        // 実行されなかった確定Errorだけなら、詳細は変わっていない。
        if (result.status !== 'rejected' || dialog.uncertain)
          this.dependencies.onOutdated();
    }
  }
}
