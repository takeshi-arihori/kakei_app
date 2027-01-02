-- ADR settlement-request-and-approval §9（#455）。選べる支出を復号せずに探すため、平文を1項目だけ足す。
-- 精算中、精算済み、取消済み、回数の上限は区別しない。復号した状態と違う行は、Codeが読まない。
--
-- 取消済みの支出は平文から見分けられず、正しい値を決められない。変更済みの支出が1件でもあれば
-- 拒否する。確認から変更までの書込はLockで止める。
LOCK TABLE expense_aggregate_record IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM expense_aggregate_record WHERE aggregate_version > 1) THEN
    RAISE EXCEPTION 'expense settlement selectable migration requires only unchanged expenses';
  END IF;
END
$$;

-- 残っているのは登録だけの支出なので、すべて選べる。以後の書込には、値の指定を必須にする。
ALTER TABLE expense_aggregate_record
  ADD COLUMN settlement_selectable boolean NOT NULL DEFAULT true;
ALTER TABLE expense_aggregate_record
  ALTER COLUMN settlement_selectable DROP DEFAULT;

-- 選べる支出の並び（登録の古い順、同時刻はexpense_idの昇順）。
CREATE INDEX expense_aggregate_record_group_selectable_idx
  ON expense_aggregate_record (group_id, created_at, expense_id)
  WHERE settlement_selectable;
