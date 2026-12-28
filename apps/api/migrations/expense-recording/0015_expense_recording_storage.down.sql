-- 表が空の開発・Test環境だけで使う。支出が1件でもあれば拒否し、Data適用後はForward-fixする。
-- locatorは支出なしでは存在しないので、支出だけを確かめる。確認からDROPまでの書込はLockで止める。
LOCK TABLE expense_aggregate_record, expense_operation_locator IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM expense_aggregate_record LIMIT 1) THEN
    RAISE EXCEPTION 'expense storage down migration requires an empty schema';
  END IF;
END
$$;

DROP TABLE expense_operation_locator;
DROP TABLE expense_aggregate_record;

DELETE FROM app_schema_migrations WHERE version = 15;
