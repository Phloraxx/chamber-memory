CREATE VIRTUAL TABLE facts_fts USING fts5(text, topic, tokenize = 'porter unicode61 remove_diacritics 2');
--> statement-breakpoint
INSERT INTO facts_fts(facts_fts, rank) VALUES ('secure-delete', 1);
--> statement-breakpoint
INSERT INTO facts_fts(rowid, text, topic) SELECT rowid, text, replace(replace(key, '.', ' '), '-', ' ') FROM facts;
--> statement-breakpoint
CREATE TRIGGER facts_fts_insert AFTER INSERT ON facts BEGIN
  INSERT INTO facts_fts(rowid, text, topic) VALUES (new.rowid, new.text, replace(replace(new.key, '.', ' '), '-', ' '));
END;
--> statement-breakpoint
CREATE TRIGGER facts_fts_delete AFTER DELETE ON facts BEGIN
  DELETE FROM facts_fts WHERE rowid = old.rowid;
END;
