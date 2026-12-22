-- New cafés get 1 month free (was 3). Cafés that already joined were promised
-- 3 months, so their end date is written down first and stays as it was.
UPDATE cafes
   SET platform_free_until = ((created_at AT TIME ZONE 'Asia/Kolkata')::date + INTERVAL '3 months')::date
 WHERE platform_free_until IS NULL;

UPDATE platform_settings
   SET value = jsonb_set(value, '{free_months}', '1')
 WHERE key = 'platform_charge';
