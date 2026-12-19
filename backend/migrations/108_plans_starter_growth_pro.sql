-- Plans by size: Starter / Growth / Pro, each with a monthly maximum.
UPDATE platform_settings
   SET value = jsonb_set(value, '{tiers}', '[
     {"label": "Starter", "max_tables": 8,    "pct": 2, "cap": 1499},
     {"label": "Growth",  "max_tables": 20,   "pct": 3, "cap": 2999},
     {"label": "Pro",     "max_tables": null, "pct": 4, "cap": 4999}
   ]'::jsonb)
 WHERE key = 'platform_charge';
