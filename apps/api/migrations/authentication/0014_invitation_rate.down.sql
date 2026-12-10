-- 使用後の招待予算を空に戻さず、追加Migrationで前進修正する。
DO $$
BEGIN
  RAISE EXCEPTION 'invitation rate migration is forward-only';
END
$$;
