/**
 * 画面を持たないControllerを`useSyncExternalStore`で購読させるための状態の入れ物。
 * 状態遷移は持たず、Controllerが決めた次の状態を保持して購読者へ通知するだけにする。
 * `set`を持つのでControllerのprivate Fieldに置き、Viewへは購読用の3つの関数だけを渡す。
 */
export class ExternalStore<State> {
  private state: State;
  private readonly listeners = new Set<() => void>();

  /** @param initial 作成直後の状態。SSR中とHydration中に返す固定値にもなる。 */
  constructor(private readonly initial: State) {
    this.state = initial;
  }

  /** @returns 現在の状態。次の`set`まで同じ参照を返す。 */
  readonly getSnapshot = (): State => this.state;

  /** @returns SSR中とHydration中だけに使う、作成時の固定の初期状態。`set`の後も変わらない。 */
  readonly getServerSnapshot = (): State => this.initial;

  /**
   * @param listener 状態を置き換えるたびに呼ぶ通知先。同じ関数は1つとして扱う。
   * @returns 購読の解除。
   */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** @param state 次の状態。保持してから全購読者へ通知するので、通知先は新しい状態を読める。 */
  set(state: State): void {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}
