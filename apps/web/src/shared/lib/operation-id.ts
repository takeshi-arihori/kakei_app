/**
 * 冪等Mutationの操作IDの寿命だけを持つ共通部品（#342 §4、`frontend.md`の冪等Mutation）。
 * 1回の意図の間は同じ値を返し、memoryの外へ書かない。いつ破棄するか、入力の固定、表示と文言は各Controllerが決める。
 */
export class OperationId {
  private current: string | undefined;

  /** @param generate 暗号学的乱数による小文字UUIDv4（`crypto.randomUUID()`）。 */
  constructor(private readonly generate: () => string) {}

  /** @returns 進行中の意図の操作ID。なければ新しい意図として1つ作る。結果不明の再送では同じ値になる。 */
  acquire(): string {
    return (this.current ??= this.generate());
  }

  /** 意図を終える（成功・確定Error・結果不明の間のCancel）。次の`acquire`は新しい値を作る。 */
  discard(): void {
    this.current = undefined;
  }
}
