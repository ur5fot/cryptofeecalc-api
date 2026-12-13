-- Feedback sent from the form on cryptofeecalc.com
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  message TEXT NOT NULL,
  contact TEXT,
  page TEXT,
  country TEXT,
  user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_feedback_created_at ON feedback (created_at);
