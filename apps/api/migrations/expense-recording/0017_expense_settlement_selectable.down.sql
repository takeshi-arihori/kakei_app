-- 精算の出来事を持つ支出（schema版3）が1件もないときだけ、0016の定義へ戻す。1件でもあれば拒否し、
-- Forward-fixする。前のCodeは版3を読めないためである。列の値は、暗号化した履歴から求め直せる。
LOCK TABLE expense_aggregate_record IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM expense_aggregate_record WHERE schema_version >= 3) THEN
    RAISE EXCEPTION 'expense settlement selectable down migration requires no settlement history';
  END IF;
END
$$;

DROP INDEX expense_aggregate_record_group_selectable_idx;

ALTER TABLE expense_aggregate_record DROP COLUMN settlement_selectable;

DELETE FROM app_schema_migrations WHERE version = 17;
