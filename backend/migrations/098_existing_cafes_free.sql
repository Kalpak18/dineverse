-- Cafés that joined before the platform charge was introduced get their
-- 3 free months from the launch day (17 Dec 2026), not from when they joined.
-- New cafés keep NULL = joined + 3 months.
UPDATE cafes
   SET platform_free_until = DATE '2027-03-17'
 WHERE platform_free_until IS NULL
   AND created_at < TIMESTAMPTZ '2026-12-18 00:00:00+05:30';
