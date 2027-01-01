-- ADR manual-expense-correction-and-cancellation §7（#429）。1つの支出に、登録と訂正・取消の
-- 成功記録を複数残せるようにする。同じ操作を1件に確定させる主キーは変えない。
-- 既存の行は書き換えず、平文の列も増やさない。
ALTER TABLE expense_operation_locator
  DROP CONSTRAINT expense_operation_locator_expense_id_key;

-- 支出ごとの検索用。支出への外部キーと同じ列で、支出の削除に伴う検索にも使う。
CREATE INDEX expense_operation_locator_group_expense_idx
  ON expense_operation_locator (group_id, expense_id);
