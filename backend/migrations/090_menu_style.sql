-- How the customer menu looks for this café: { preset, layout, accent }.
-- Empty object = the classic look, so existing cafés don't change.
ALTER TABLE cafes ADD COLUMN IF NOT EXISTS menu_style JSONB NOT NULL DEFAULT '{}'::jsonb;
