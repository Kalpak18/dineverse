-- Platform charge: no monthly cap. 2% / 3% / 4% of food sales by size.
-- Keeps any other admin changes to the tiers; only the caps go to 0 (= none).
UPDATE platform_settings
   SET value = jsonb_set(value, '{tiers}',
         (SELECT jsonb_agg(t || '{"cap": 0}'::jsonb) FROM jsonb_array_elements(value->'tiers') t))
 WHERE key = 'platform_charge' AND jsonb_typeof(value->'tiers') = 'array';
