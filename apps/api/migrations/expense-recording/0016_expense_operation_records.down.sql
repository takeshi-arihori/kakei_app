-- どの支出も操作が1件以下のときだけ、0015の一意制約へ戻す。訂正・取消の記録が1件でもあれば拒否し、
-- Forward-fixする。記録を消すと、再送を見落とすためである。確認から変更までの書込はLockで止める。
LOCK TABLE expense_operation_locator IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM expense_operation_locator
    GROUP BY expense_id HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'expense operation records down migration requires at most one operation per expense';
  END IF;
END
$$;

DROP INDEX expense_operation_locator_group_expense_idx;

ALTER TABLE expense_operation_locator
  ADD CONSTRAINT expense_operation_locator_expense_id_key UNIQUE (expense_id);

DELETE FROM app_schema_migrations WHERE version = 16;
