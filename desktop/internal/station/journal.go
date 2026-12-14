package station

import (
	"database/sql"
	"errors"
	_ "modernc.org/sqlite"
	"time"
)

type Record struct {
	ID      string `json:"id"`
	Title   string `json:"title"`
	Kind    string `json:"kind"`
	Printer string `json:"printer"`
	State   string `json:"state"`
	At      int64  `json:"at"`
	Detail  string `json:"detail"`
}
type journal struct{ *sql.DB }

var diskError = errors.New("无法持久保存打印记录，已停止接单，请检查磁盘")

func openJournal(path string) (journal, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return journal{}, err
	}
	db.SetMaxOpenConns(1)
	_, err = db.Exec(`PRAGMA journal_mode = WAL;
        PRAGMA synchronous = FULL;
        PRAGMA busy_timeout = 4000;
        CREATE TABLE IF NOT EXISTS jobs(
          scope TEXT NOT NULL, id TEXT NOT NULL, title TEXT NOT NULL, kind TEXT NOT NULL,
          printer TEXT NOT NULL, state TEXT NOT NULL, at INTEGER NOT NULL, detail TEXT NOT NULL,
          PRIMARY KEY(scope,id));
        CREATE INDEX IF NOT EXISTS jobs_history ON jobs(scope, at DESC);
        CREATE TABLE IF NOT EXISTS prefs(k TEXT PRIMARY KEY,v TEXT);
        UPDATE jobs SET state='review',detail='上次执行中断，请在 Hydro 核对' WHERE state='dispatching';`)
	if err != nil {
		db.Close()
		return journal{}, diskError
	}
	return journal{db}, nil
}

func (j journal) paused() bool {
	var v string
	if j.QueryRow("SELECT v FROM prefs WHERE k='paused'").Scan(&v) != nil {
		return true
	}
	return v != "false"
}
func (j journal) pause(b bool) error {
	v := "false"
	if b {
		v = "true"
	}
	if _, err := j.Exec("INSERT OR REPLACE INTO prefs(k,v) VALUES('paused',?)", v); err != nil {
		return diskError
	}
	return nil
}

// Claim IDs include the grant suffix. A retry of the same ID cannot produce a second dispatch.
func (j journal) reserve(scope string, r Record) (bool, error) {
	res, err := j.Exec("INSERT OR IGNORE INTO jobs VALUES(?,?,?,?,?,?,?,?)", scope, r.ID, r.Title, r.Kind, r.Printer, r.State, time.Now().UnixMilli(), r.Detail)
	if err != nil {
		return false, diskError
	}
	n, err := res.RowsAffected()
	if err != nil {
		return false, diskError
	}
	return n == 1, nil
}
func (j journal) mark(scope, id, state, detail string) error {
	res, err := j.Exec("UPDATE jobs SET state=?, detail=? WHERE scope=? AND id=?", state, detail, scope, id)
	if err != nil {
		return diskError
	}
	if n, e := res.RowsAffected(); e != nil || n != 1 {
		return diskError
	}
	return nil
}
func (j journal) list(scope string, recovering bool) ([]Record, error) {
	stmt := "SELECT id,title,kind,printer,state,at,detail FROM jobs WHERE scope=? "
	if recovering {
		stmt += "AND state IN ('report','review') ORDER BY at"
	} else {
		stmt += "ORDER BY (state IN ('report','review')) DESC,at DESC,rowid DESC LIMIT 100"
	}
	rows, err := j.Query(stmt, scope)
	if err != nil {
		return nil, diskError
	}
	defer rows.Close()
	out := []Record{}
	for rows.Next() {
		var r Record
		if rows.Scan(&r.ID, &r.Title, &r.Kind, &r.Printer, &r.State, &r.At, &r.Detail) != nil {
			return nil, diskError
		}
		out = append(out, r)
	}
	if rows.Err() != nil {
		return nil, diskError
	}
	return out, nil
}
func (j journal) prune() error {
	_, err := j.Exec("DELETE FROM jobs WHERE state IN ('done','released','settled','test') AND at < ?", time.Now().Add(-30*24*time.Hour).UnixMilli())
	return err
}
