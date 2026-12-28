ALTER TABLE merchant_feed ADD COLUMN format text NOT NULL DEFAULT 'csv' CHECK (format IN ('csv','xlsx','json'));
ALTER TABLE feed_run ADD COLUMN format text NOT NULL DEFAULT 'csv' CHECK (format IN ('csv','xlsx','json'));
