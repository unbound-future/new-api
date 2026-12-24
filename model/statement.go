package model

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"sync"
	"sync/atomic"
	"time"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

var StatementZone = time.FixedZone("Asia/Shanghai", 8*3600)

type StatementRow struct {
	ID              int64          `gorm:"primaryKey;index:idx_statement_day_id,priority:2"`
	Day             string         `gorm:"size:10;index:idx_statement_day_id,priority:1"`
	Fingerprint     string         `gorm:"size:64;uniqueIndex" json:"-"`
	Customer        string         `gorm:"size:191;index"`
	Model           string         `gorm:"size:191;index"`
	ChannelID       int            `gorm:"index"`
	Kind            string         `gorm:"size:20"`
	Terms           StatementTerms `gorm:"serializer:json;type:text"`
	StatementTotals `gorm:"embedded"`
	Retired         int64  `gorm:"not null;default:0"`
	NetUSD          string `gorm:"-"`
	BaseUSD         string `gorm:"-"`
}

type statementLink struct {
	LogID   int64  `gorm:"primaryKey;autoIncrement:false;index:idx_statement_row_log,priority:2"`
	RowID   int64  `gorm:"index:idx_statement_row_log,priority:1"`
	TaskKey string `gorm:"size:64;index"`
}

type statementPurge struct {
	Day           string `gorm:"size:10;primaryKey"`
	Operator      int
	At            int64
	Rows, Entries int64
	Finished      bool
}

type StatementProgress struct {
	ID          int
	StartID     int64
	Start       int64
	Last        int64
	Cursor      int64
	VerifiedDay string `gorm:"size:10"`
	Revision    int64
	Sweep       int64
	ReplayAfter int64
	ReplayAt    int64
	ReplayUntil int64
	Loss        int64
}

type statementEngine struct {
	db, logs      *gorm.DB
	pressure      func() bool
	paused        atomic.Bool
	failed        atomic.Bool
	work          sync.Mutex
	summary       statementSummaryCache
	load          statementLoad
	poolLoad      func() int
	deletedBefore atomic.Int64
}

var statements *statementEngine
var errBusy = errors.New("statement paused")

func statementDay(ts int64) string { return time.Unix(ts, 0).In(StatementZone).Format(time.DateOnly) }

func (e *statementEngine) init(start int64) error {
	// Run before AutoMigrate so SQLite table rebuilds get their indexes back.
	if e.db.Migrator().HasColumn(&StatementRow{}, "unverified") {
		mysql := common.UsingMainDatabase(common.DatabaseTypeMySQL)
		if err := e.db.Transaction(func(tx *gorm.DB) error {
			if err := migrateStatementGroups(tx); err != nil {
				return err
			}
			if mysql {
				return nil
			}
			return tx.Migrator().DropColumn(&StatementRow{}, "unverified")
		}); err != nil {
			return err
		}
		// MySQL DDL commits implicitly. The rekey pass is safe to retry.
		if mysql {
			if err := e.db.Migrator().DropColumn(&StatementRow{}, "unverified"); err != nil {
				return err
			}
		}
	}
	if err := e.db.AutoMigrate(&StatementProgress{}, &StatementRow{}, &statementLink{}, &statementPurge{}); err != nil {
		return err
	}
	// Freeze first activation. An existing database never gets a new cut-off on restart.
	var last []Log
	if err := e.logs.Select("id").Order("id DESC").Limit(1).Find(&last).Error; err != nil {
		return err
	}
	state := StatementProgress{ID: 1, Start: start, ReplayAt: start}
	if len(last) > 0 {
		state.Cursor = int64(last[0].Id)
		state.StartID = state.Cursor
	}
	return e.db.Clauses(clause.OnConflict{DoNothing: true}).Create(&state).Error
}

// The old review flag was part of the grouping key. Rekey existing totals
// instead of replaying logs, which may already have been purged.
func migrateStatementGroups(tx *gorm.DB) error {
	// Avoid cached SELECT * plans spanning the old and new layouts.
	tx = tx.Session(&gorm.Session{QueryFields: true})
	var progress StatementProgress
	if err := lockForUpdate(tx).Limit(1).Find(&progress).Error; err != nil {
		return err
	}
	var after int64
	for {
		var rows []StatementRow
		if err := tx.Where("id > ?", after).Order("id").Limit(100).Find(&rows).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return nil
		}
		for _, row := range rows {
			after = row.ID
			key, err := statementFingerprint(row.Day, row.Terms)
			if err != nil {
				return err
			}
			if key == row.Fingerprint {
				continue
			}
			var target StatementRow
			if err := tx.Where("fingerprint = ?", key).Limit(1).Find(&target).Error; err != nil {
				return err
			}
			if target.ID == 0 {
				row.Fingerprint = key
				if err := tx.Model(&row).Select("Terms", "Fingerprint").Updates(&row).Error; err != nil {
					return err
				}
				continue
			}
			target.add(row.StatementTotals)
			target.Retired += row.Retired
			if err := tx.Save(&target).Error; err != nil {
				return err
			}
			if err := tx.Model(&statementLink{}).Where("row_id = ?", row.ID).Update("row_id", target.ID).Error; err != nil {
				return err
			}
			if err := tx.Delete(&row).Error; err != nil {
				return err
			}
		}
	}
}

// Disabled by default. Dedicated small pools isolate expensive reads from
// foreground connections. Runtime failures do not stop relay initialization.
func StartStatements() {
	if !common.GetEnvOrDefaultBool("ADMIN_STATEMENTS", false) {
		return
	}
	if common.UsingLogDatabase(common.DatabaseTypeClickHouse) {
		common.SysError("Statements require a relational log database with stable log IDs")
		return
	}
	db, _, err := chooseDB("SQL_DSN", false)
	if err != nil {
		common.SysError("Statement pool unavailable")
		return
	}
	logs := db
	if os.Getenv("LOG_SQL_DSN") != "" {
		logs, _, err = chooseDB("LOG_SQL_DSN", true)
		if err != nil {
			_ = closeDB(db)
			common.SysError("Statement log pool unavailable")
			return
		}
	}
	for _, pool := range []*gorm.DB{db, logs} {
		sqlDB, _ := pool.DB()
		sqlDB.SetMaxOpenConns(3)
		sqlDB.SetMaxIdleConns(1)
	}
	mainPool, _ := DB.DB()
	logPool, _ := LOG_DB.DB()
	e := &statementEngine{db: db, logs: logs}
	pools := []*sql.DB{mainPool}
	if logPool != mainPool {
		pools = append(pools, logPool)
	}
	e.poolLoad = func() int {
		percent := 0
		var waited time.Duration
		for _, pool := range pools {
			s := pool.Stats()
			waited += s.WaitDuration
			if s.MaxOpenConnections > 0 {
				percent = max(percent, s.InUse*100/s.MaxOpenConnections)
			}
		}
		e.load.observeWait(time.Now().UnixMilli(), waited)
		return percent
	}
	e.poolLoad() // baseline the cumulative wait counter before accepting work
	e.pressure = func() bool {
		m := common.GetSystemStatus()
		return m.CPUOverloaded || m.MemoryOverloaded || m.DiskOverloaded ||
			m.CPUUsage >= 85 || m.MemoryUsage >= 90 || e.poolLoad() >= 80 ||
			e.load.pausedUntil.Load() > time.Now().UnixMilli()
	}
	if common.IsMasterNode {
		if err = e.init(time.Now().Unix()); err != nil {
			common.SysError("Cannot initialize statements; relay remains available")
			_ = closeDB(db)
			if logs != db {
				_ = closeDB(logs)
			}
			return
		}
	}
	statements = e
	statementsOn.Store(true)
	if common.IsMasterNode && common.GetEnvOrDefaultBool("ADMIN_STATEMENTS_WORKER", true) {
		go e.run()
	} else if common.IsMasterNode {
		e.paused.Store(true)
	}
}

func (e *statementEngine) run() {
	tick := time.NewTicker(30 * time.Second)
	defer tick.Stop()
	var next time.Time
	for range tick.C {
		now := time.Now()
		if e.pressure() {
			if !e.paused.Swap(true) {
				common.SysLog("Statements paused under load")
			}
			continue
		}
		if !e.paused.Swap(false) && now.Before(next) {
			continue
		}
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
		err := e.cycle(ctx, now.Unix())
		cancel()
		if errors.Is(err, errBusy) {
			e.paused.Store(true)
			continue
		}
		if err != nil {
			e.failed.Store(true)
			common.SysError("Statement worker deferred; retrying from last committed batch")
			next = time.Now().Add(time.Minute)
		} else {
			e.failed.Store(false)
			next = now.Add(5 * time.Minute)
		}
	}
}

func (e *statementEngine) state(ctx context.Context) (s StatementProgress, err error) {
	err = e.db.WithContext(ctx).First(&s, 1).Error
	return
}

// Progress, aggregate deltas and links commit together. The revision check
// discards speculative reads if a peer finished a batch or purged a day.
func (e *statementEngine) commit(ctx context.Context, s StatementProgress, fn func(*gorm.DB, *StatementProgress) error) error {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	return e.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var current StatementProgress
		if err := lockForUpdate(tx).First(&current, 1).Error; err != nil {
			return err
		}
		if current.Revision != s.Revision {
			return errBusy
		}
		if err := fn(tx, &current); err != nil {
			return err
		}
		current.Revision++
		if cutoff := e.deletedBefore.Load(); cutoff > max(s.Last, s.Start) {
			lastStatementLoss.Store(cutoff)
		}
		current.Loss = max(current.Loss, lastStatementLoss.Load())
		return tx.Save(&current).Error
	})
}

func (e *statementEngine) cycle(ctx context.Context, now int64) error {
	if err := e.acquire(ctx); err != nil {
		return err
	}
	defer e.work.Unlock()
	if !common.LogConsumeEnabled {
		lastStatementLoss.Store(now)
	}
	// Freeze the forward scan. Otherwise the last few inserts arriving
	// during each commit can keep driving tiny transactions indefinitely.
	var high int64
	if err := e.logs.WithContext(ctx).Model(&Log{}).Select("COALESCE(MAX(id), 0)").Scan(&high).Error; err != nil {
		return err
	}
	for {
		limit := e.batchLimit()
		if limit == 0 {
			e.paused.Store(true)
			return errBusy
		}
		s, err := e.state(ctx)
		if err != nil {
			return err
		}
		if s.Cursor >= high {
			break
		}
		var logs []Log
		q := e.logs.WithContext(ctx).Omit("Content", "Ip", "UpstreamRequestId", "ChannelName").Where("id > ? AND id <= ?", s.Cursor, high).Order("id").Limit(limit)
		if err = q.Find(&logs).Error; err != nil {
			return err
		}
		if len(logs) == 0 {
			break
		}
		err = e.commit(ctx, s, func(tx *gorm.DB, p *StatementProgress) error {
			p.Cursor = int64(logs[len(logs)-1].Id)
			return applyStatementBatch(tx, logs, p)
		})
		if err != nil {
			return err
		}
		if int64(logs[len(logs)-1].Id) >= high {
			break
		}
	}
	// Reconcile by event time as well as ID: transactions can commit out of
	// order. Keep an indexed, restartable daily sweep independent of the cursor.
	for {
		limit := e.batchLimit()
		if limit == 0 {
			e.paused.Store(true)
			return errBusy
		}
		s, err := e.state(ctx)
		if err != nil {
			return err
		}
		until := s.ReplayUntil
		if until == 0 {
			until = now
		}
		// The usual overlap contains only published rows. Read the two
		// indexed fields first, then fetch payloads only for missing IDs.
		var window []Log
		err = e.logs.WithContext(ctx).Select("created_at", "id").Where("(created_at,id) > (?,?) AND created_at <= ? AND id > ? AND type IN ?", s.ReplayAt, s.ReplayAfter, until, s.StartID, []int{LogTypeConsume, LogTypeRefund}).Order("created_at,id").Limit(limit).Find(&window).Error
		if err != nil {
			return err
		}
		done := len(window) < limit
		var logs []Log
		if len(window) > 0 {
			ids := make([]int64, len(window))
			for i, l := range window {
				ids[i] = int64(l.Id)
			}
			var linked []int64
			if err = e.db.WithContext(ctx).Model(&statementLink{}).Where("log_id IN ?", ids).Pluck("log_id", &linked).Error; err != nil {
				return err
			}
			if len(linked) < len(ids) {
				known := make(map[int64]bool, len(linked))
				for _, id := range linked {
					known[id] = true
				}
				var missing []int64
				for _, id := range ids {
					if !known[id] {
						missing = append(missing, id)
					}
				}
				if err = e.logs.WithContext(ctx).Omit("Content", "Ip", "UpstreamRequestId", "ChannelName").Where("id IN ?", missing).Find(&logs).Error; err != nil {
					return err
				}
			}
		}
		err = e.commit(ctx, s, func(tx *gorm.DB, p *StatementProgress) error {
			if err := applyStatementBatch(tx, logs, p); err != nil {
				return err
			}
			if !done {
				last := window[len(window)-1]
				p.ReplayAt = last.CreatedAt
				p.ReplayAfter = int64(last.Id)
				p.ReplayUntil = until
				return nil
			}
			p.ReplayAfter = 0
			p.ReplayUntil = 0
			p.ReplayAt = max(p.Start, until-600)
			dayStart := time.Unix(until, 0).In(StatementZone)
			boundary := time.Date(dayStart.Year(), dayStart.Month(), dayStart.Day(), 0, 0, 0, 0, StatementZone).Unix()
			if statementDay(until) != statementDay(p.Last) && p.Last != 0 && boundary > p.Start {
				last := time.Unix(p.Last, 0).In(StatementZone)
				p.ReplayAt = max(p.Start, time.Date(last.Year(), last.Month(), last.Day(), 0, 0, 0, 0, StatementZone).Unix())
			} else {
				p.VerifiedDay = statementDay(boundary - 1)
			}
			p.Last = until
			return nil
		})
		if err != nil {
			return err
		}
		if done {
			break
		}
	}
	// Bounded maintenance pass: process pending purges even when no new
	// requests arrived. Recheck load and release locks between batches.
	deadline := time.Now().Add(5 * time.Second)
	for i := 0; i < 100 && time.Now().Before(deadline); i++ {
		if err := e.sweep(ctx); err != nil {
			return err
		}
		s, err := e.state(ctx)
		if err != nil {
			return err
		}
		if s.Sweep == 0 {
			var open []statementPurge
			if err = e.db.WithContext(ctx).Where("finished = ?", false).Limit(1).Find(&open).Error; err != nil {
				return err
			}
			if len(open) == 0 {
				break
			}
		}
	}
	return nil
}

func statementFingerprint(day string, t StatementTerms) (string, error) {
	rates := t.Rates
	t.Rates = nil
	encoded, err := common.Marshal(t)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%s:%s:%v", day, encoded, rates)))), nil
}

func applyStatementBatch(tx *gorm.DB, logs []Log, p *StatementProgress) error {
	ids := make([]int64, 0, len(logs))
	eligible := func(l Log) bool {
		return (l.Type == LogTypeConsume || l.Type == LogTypeRefund) && l.CreatedAt >= p.Start && int64(l.Id) > p.StartID
	}
	for _, l := range logs {
		if eligible(l) {
			ids = append(ids, int64(l.Id))
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var done []int64
	if err := tx.Model(&statementLink{}).Where("log_id IN ?", ids).Pluck("log_id", &done).Error; err != nil {
		return err
	}
	seen := map[int64]bool{}
	for _, id := range done {
		seen[id] = true
	}
	if len(seen) == len(ids) {
		return nil
	}
	days := map[string]bool{}
	for _, l := range logs {
		if eligible(l) && !seen[int64(l.Id)] {
			days[statementDay(l.CreatedAt)] = false
		}
	}
	var keys, removed []string
	for d := range days {
		keys = append(keys, d)
	}
	if err := tx.Model(&statementPurge{}).Where("day IN ?", keys).Pluck("day", &removed).Error; err != nil {
		return err
	}
	for _, d := range removed {
		days[d] = true
	}
	cache := statementPriceCache{}
	rows := map[string]*StatementRow{}
	pending := map[string][]statementLink{}
	keys = nil
	for _, l := range logs {
		id := int64(l.Id)
		if !eligible(l) || seen[id] {
			continue
		}
		day := statementDay(l.CreatedAt)
		if days[day] {
			continue
		}
		t, v, task := cache.read(l)
		key, err := statementFingerprint(day, t)
		if err != nil {
			return err
		}
		if rows[key] == nil {
			rows[key] = &StatementRow{Day: day, Fingerprint: key, Customer: t.Customer, Model: t.Model, ChannelID: t.ChannelID, Kind: t.Kind, Terms: t}
			keys = append(keys, key)
		}
		rows[key].add(v)
		pending[key] = append(pending[key], statementLink{LogID: id, TaskKey: task})
	}
	if len(rows) == 0 {
		return nil
	}
	var existing []StatementRow
	if err := tx.Omit("Terms").Where("fingerprint IN ?", keys).Find(&existing).Error; err != nil {
		return err
	}
	for _, r := range existing {
		row := rows[r.Fingerprint]
		row.ID = r.ID
		row.add(r.StatementTotals)
	}
	batch := make([]*StatementRow, 0, len(rows))
	for _, key := range keys {
		batch = append(batch, rows[key])
	}
	// Serialize writers via the progress lock. Explicit totals also preserve zeros.
	update := clause.AssignmentColumns([]string{"input", "output", "reads", "writes", "write5m", "write1h", "write12h", "calls", "free", "entries", "quota", "unknown_input", "unknown_base", "before"})
	if err := tx.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "fingerprint"}}, DoUpdates: update}).CreateInBatches(batch, 20).Error; err != nil {
		return err
	}
	// MySQL auto IDs are not contiguous for mixed inserts and updates.
	var saved []StatementRow
	if err := tx.Select("id", "fingerprint").Where("fingerprint IN ?", keys).Find(&saved).Error; err != nil {
		return err
	}
	if len(saved) != len(rows) {
		return errors.New("statement rows incomplete")
	}
	links := make([]statementLink, 0, len(ids)-len(done))
	for _, row := range saved {
		for _, l := range pending[row.Fingerprint] {
			l.RowID = row.ID
			links = append(links, l)
		}
	}
	return tx.CreateInBatches(&links, 200).Error
}

// Empty links are receipts only. Keep their IDs to prevent a restored raw
// log from increasing a published total, but drop every reference to its row.
func (e *statementEngine) sweep(ctx context.Context) error {
	limit := min(500, e.batchLimit())
	if limit == 0 {
		return errBusy
	}
	s, err := e.state(ctx)
	if err != nil {
		return err
	}
	var ids, found, missing []int64
	if err = e.db.WithContext(ctx).Model(&statementLink{}).Where("log_id > ?", s.Sweep).Order("log_id").Limit(limit).Pluck("log_id", &ids).Error; err != nil {
		return err
	}
	if len(ids) > 0 {
		if err = e.logs.WithContext(ctx).Model(&Log{}).Where("id IN ?", ids).Pluck("id", &found).Error; err != nil {
			return err
		}
		exists := map[int64]bool{}
		for _, id := range found {
			exists[id] = true
		}
		for _, id := range ids {
			if !exists[id] {
				missing = append(missing, id)
			}
		}
	}
	return e.commit(ctx, s, func(tx *gorm.DB, p *StatementProgress) error {
		p.Sweep = 0
		if len(ids) == limit {
			p.Sweep = ids[len(ids)-1]
		}
		if len(missing) > 0 {
			var retired []struct {
				RowID int64
				N     int64
			}
			if err := tx.Model(&statementLink{}).Select("row_id, COUNT(*) AS n").Where("log_id IN ? AND row_id <> 0", missing).Group("row_id").Scan(&retired).Error; err != nil {
				return err
			}
			for _, r := range retired {
				if err := tx.Model(&StatementRow{}).Where("id = ?", r.RowID).UpdateColumn("retired", gorm.Expr("retired + ?", r.N)).Error; err != nil {
					return err
				}
			}
			if err := tx.Model(&statementLink{}).Where("log_id IN ? AND row_id <> 0", missing).Updates(map[string]any{"row_id": 0, "task_key": ""}).Error; err != nil {
				return err
			}
		}
		var purges []statementPurge
		if err := tx.Where("finished = ?", false).Order("day").Limit(1).Find(&purges).Error; err != nil {
			return err
		}
		if len(purges) == 0 {
			return nil
		}
		var rows []int64
		if err := tx.Model(&StatementRow{}).Where("day = ?", purges[0].Day).Limit(100).Pluck("id", &rows).Error; err != nil {
			return err
		}
		if len(rows) == 0 {
			return tx.Model(&purges[0]).Update("finished", true).Error
		}
		var refs []int64
		if err := tx.Model(&statementLink{}).Where("row_id IN ?", rows).Limit(limit).Pluck("log_id", &refs).Error; err != nil {
			return err
		}
		if len(refs) > 0 {
			if err := tx.Where("log_id IN ?", refs).Delete(&statementLink{}).Error; err != nil {
				return err
			}
			if len(refs) == limit {
				return nil
			}
		}
		return tx.Where("id IN ?", rows).Delete(&StatementRow{}).Error
	})
}
