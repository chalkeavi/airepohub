-- Phase 1: Hacker News discovery source (§4.1)
-- Tracks which HN stories discovered a repo and the story's metrics.

ALTER TABLE discovery_queue ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'github';
ALTER TABLE discovery_queue ADD COLUMN IF NOT EXISTS hn_points integer;
ALTER TABLE discovery_queue ADD COLUMN IF NOT EXISTS hn_story_url text;
ALTER TABLE discovery_queue ADD COLUMN IF NOT EXISTS hn_comment_count integer;
ALTER TABLE discovery_queue ADD COLUMN IF NOT EXISTS hn_story_title text;

CREATE INDEX IF NOT EXISTS discovery_queue_hn_points_idx ON discovery_queue (hn_points DESC) WHERE hn_points IS NOT NULL;

COMMENT ON COLUMN discovery_queue.source_type IS 'github or hn';
COMMENT ON COLUMN discovery_queue.hn_points IS 'HN story score at discovery time';
COMMENT ON COLUMN discovery_queue.hn_story_url IS 'https://news.ycombinator.com/item?id=<storyId>';
COMMENT ON COLUMN discovery_queue.hn_comment_count IS 'Comment count at discovery time';
