-- Minimal SQLite research contract, synthetic demo only. Session-local time offsets in milliseconds.
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS plan(
  study TEXT NOT NULL, person TEXT NOT NULL, pair INTEGER NOT NULL CHECK(pair>0),
  task_a TEXT NOT NULL, task_b TEXT NOT NULL, ta INTEGER NOT NULL, tb INTEGER NOT NULL CHECK(tb>ta+300),
  PRIMARY KEY(study,person,pair), CHECK(task_a<>task_b)
);
CREATE TABLE IF NOT EXISTS decision(
  study TEXT NOT NULL, person TEXT NOT NULL, pair INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('RANDOMIZED','INELIGIBLE')),
  reason TEXT NOT NULL, policy TEXT NOT NULL, action TEXT, p_self REAL, draw REAL,
  PRIMARY KEY(study,person,pair), FOREIGN KEY(study,person,pair) REFERENCES plan,
  CHECK((status='RANDOMIZED' AND action IS NOT NULL AND action IN ('direct','self')
       AND p_self IS NOT NULL AND 0<p_self AND p_self<1 AND draw IS NOT NULL AND 0<=draw AND draw<1
       AND (action='self')=(draw<p_self))
       OR (status='INELIGIBLE' AND action IS NULL AND p_self IS NULL AND draw IS NULL))
);
-- M1 has no randomized silent arm. Future protocols must add an immutable full probability vector before use.
CREATE TABLE IF NOT EXISTS event(
  study TEXT NOT NULL, person TEXT NOT NULL, pair INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK(phase IN ('A','B')), nonce TEXT NOT NULL, ms INTEGER NOT NULL CHECK(ms>=0),
  kind TEXT NOT NULL CHECK(kind IN ('display_ack','display_failed','help_requested','human_edit_valid','window_ok','gap','open','machine_paste','resume')),
  PRIMARY KEY(study,person,nonce), FOREIGN KEY(study,person,pair) REFERENCES decision
);
CREATE TRIGGER IF NOT EXISTS prevent_edit BEFORE UPDATE ON decision BEGIN SELECT RAISE(ABORT,'append decisions only'); END;
