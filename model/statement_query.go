package model

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"
)

type StatementQuery struct {
	From      string `form:"from"`
	To        string `form:"to"`
	Customer  string `form:"customer"`
	Model     string `form:"model"`
	ChannelID int    `form:"channel"`
	Kind      string `form:"kind"`
	After     int64  `form:"after"`
	Day       string `form:"day"`
}
type StatementList struct {
	Rows                        []StatementRow
	Totals                      *StatementSummary
	Progress                    StatementProgress
	Paused, Delayed, Incomplete bool
	Next                        int64
	NextDay                     string
}

type StatementSummary struct {
	Rows, Calls, Input, Output int64
	UnknownInput               bool
	BaseUSD, NetUSD            string
}

// This cache lives on the statements engine, not on the relay path. Every
// committed batch and purge advances Revision, including on other nodes.
type statementSummaryCache struct {
	mu       sync.Mutex
	revision int64
	values   map[StatementQuery]StatementSummary
}

var ErrStatementRange = errors.New("invalid statement selection")

func (q StatementQuery) valid() bool {
	a, e1 := time.Parse(time.DateOnly, q.From)
	b, e2 := time.Parse(time.DateOnly, q.To)
	return e1 == nil && e2 == nil && !a.After(b) && b.Sub(a) < 366*24*time.Hour && q.After >= 0 && (q.Day == "" || q.Day >= q.From && q.Day <= q.To)
}
func visibleRows(db *gorm.DB) *gorm.DB {
	return db.Model(&StatementRow{}).Where("day NOT IN (?)", db.Model(&statementPurge{}).Select("day"))
}
func (q StatementQuery) filtered(db *gorm.DB) *gorm.DB {
	tx := visibleRows(db).Where("day BETWEEN ? AND ?", q.From, q.To)
	if q.Customer != "" {
		tx = tx.Where("customer = ?", q.Customer)
	}
	if q.Model != "" {
		tx = tx.Where("model = ?", q.Model)
	}
	if q.ChannelID != 0 {
		tx = tx.Where("channel_id = ?", q.ChannelID)
	}
	if q.Kind != "" {
		tx = tx.Where("kind = ?", q.Kind)
	}
	return tx
}

func (q StatementQuery) fetch(db *gorm.DB, limit int) (list StatementList, err error) {
	if !q.valid() {
		return list, ErrStatementRange
	}
	tx := q.filtered(db)
	if q.Day != "" {
		tx = tx.Where("(day, id) < (?, ?)", q.Day, q.After)
	}
	err = tx.Order("day DESC, id DESC").Limit(limit + 1).Find(&list.Rows).Error
	if len(list.Rows) > limit {
		list.Rows = list.Rows[:limit]
		last := list.Rows[limit-1]
		list.Next = last.ID
		list.NextDay = last.Day
	}
	return
}

type statementSum struct {
	StatementSummary
	base, net               decimal.Decimal
	missingBase, missingNet bool
}

func (s *statementSum) add(r *StatementRow) {
	s.Rows++
	s.Calls += r.Calls
	s.Input += r.Input
	s.Output += r.Output
	s.UnknownInput = s.UnknownInput || r.UnknownInput > 0
	if v, ok := r.amountUSD(true); ok {
		s.base = s.base.Add(v)
	} else {
		s.missingBase = true
	}
	if v, ok := r.amountUSD(false); ok {
		s.net = s.net.Add(v)
	} else {
		s.missingNet = true
	}
}

func (s *statementSum) result() StatementSummary {
	if !s.missingBase {
		s.BaseUSD = s.base.String()
	}
	if !s.missingNet {
		s.NetUSD = s.net.String()
	}
	return s.StatementSummary
}

// For multi-page selections stream only the daily summary fields. The quota
// unit belongs to each row's snapshot, and Before is stored as decimal text:
// SQL SUM on either raw column would lose units or precision.
func (e *statementEngine) filteredTotals(tx *gorm.DB, q StatementQuery, page StatementList) (*StatementSummary, error) {
	var sum statementSum
	if q.Day == "" && page.Next == 0 {
		for i := range page.Rows {
			sum.add(&page.Rows[i])
		}
		total := sum.result()
		return &total, nil
	}
	q.After, q.Day = 0, ""
	cache := &e.summary
	// Never queue expensive scans behind one another or block the worker.
	if !cache.mu.TryLock() {
		return nil, nil
	}
	defer cache.mu.Unlock()
	if cache.revision == page.Progress.Revision {
		if total, ok := cache.values[q]; ok {
			return &total, nil
		}
	}
	if e.pressure() {
		return nil, nil
	}
	rows, err := q.filtered(tx).Select([]string{"terms", "before", "unknown_base", "quota", "calls", "input", "unknown_input", "output"}).Rows()
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		if sum.Rows%256 == 0 && e.pressure() {
			return nil, nil
		}
		var r StatementRow
		var terms []byte
		if err := rows.Scan(&terms, &r.Before, &r.UnknownBase, &r.Quota, &r.Calls, &r.Input, &r.UnknownInput, &r.Output); err != nil {
			return nil, err
		}
		var snapshot struct{ Unit float64 }
		if err := common.Unmarshal(terms, &snapshot); err != nil {
			return nil, err
		}
		r.Terms.Unit = snapshot.Unit
		sum.add(&r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	total := sum.result()
	if cache.values == nil || cache.revision != page.Progress.Revision || len(cache.values) >= 16 {
		cache.revision = page.Progress.Revision
		cache.values = make(map[StatementQuery]StatementSummary)
	}
	cache.values[q] = total
	return &total, nil
}

func statementReadOptions() *sql.TxOptions {
	if common.UsingMainDatabase(common.DatabaseTypeSQLite) {
		return nil
	}
	return &sql.TxOptions{Isolation: sql.LevelRepeatableRead, ReadOnly: true}
}

func ListStatements(ctx context.Context, q StatementQuery) (list StatementList, err error) {
	e := statements
	if e == nil {
		return list, errBusy
	}
	err = e.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		page, err := q.fetch(tx, 50)
		if err != nil {
			return err
		}
		if err := tx.First(&page.Progress, 1).Error; err != nil {
			return err
		}
		list = page
		list.Totals, err = e.filteredTotals(tx, q, page)
		return err
	}, statementReadOptions())
	if err != nil {
		return list, err
	}
	for i, r := range list.Rows {
		list.Rows[i].NetUSD = r.Amount(false)
		list.Rows[i].BaseUSD = r.Amount(true)
	}
	list.Paused = e.paused.Load() || e.pressure()
	list.Delayed = list.Paused || e.failed.Load() || time.Now().Unix()-list.Progress.Last > 330
	list.Progress.Loss = max(list.Progress.Loss, lastStatementLoss.Load())
	list.Incomplete = list.Progress.Loss > 0 || !common.LogConsumeEnabled
	return
}

type StatementDetail struct {
	NetUSD, BaseUSD string
	ID              int
	At              int64
	Request         string
	OriginalDay     string
	StatementTotals
}
type StatementPage struct {
	Items         []StatementDetail
	Entries, Next int64
	Missing       bool // Missing evidence encountered, not a global count.
}

func StatementDetails(ctx context.Context, id, after int64) (page StatementPage, err error) {
	e := statements
	if e == nil || id < 1 || after < 0 {
		return page, ErrStatementRange
	}
	db := e.db.WithContext(ctx)
	var r StatementRow
	if err = visibleRows(db).First(&r, id).Error; err != nil {
		return
	}
	page.Entries = r.Entries
	page.Items = []StatementDetail{}
	page.Missing = r.Retired > 0
	const pageSize = 50
	logs := e.logs.WithContext(ctx)
	tasks := map[int64]string{}
	var raw []Log
	// The log store may be separate. Bound sparse lookups per request and
	// advance the cursor even when a whole batch of logs has expired.
	cursor := after
	for batch := range 5 {
		limit := 500
		if batch == 0 {
			limit = pageSize + 1
		}
		var refs []statementLink
		if err = db.Where("row_id = ? AND log_id > ?", id, cursor).Order("log_id").Limit(limit + 1).Find(&refs).Error; err != nil {
			return
		}
		page.Next = 0
		if len(refs) == 0 {
			break
		}
		more := len(refs) > limit
		if more {
			refs = refs[:limit]
		}
		ids := make([]int64, len(refs))
		for i, link := range refs {
			ids[i] = link.LogID
			if link.TaskKey != "" && r.Kind != "consume" {
				tasks[link.LogID] = link.TaskKey
			}
		}
		var found []Log
		if err = logs.Where("id IN ?", ids).Order("id").Limit(pageSize + 1 - len(raw)).Find(&found).Error; err != nil {
			return
		}
		raw = append(raw, found...)
		if len(raw) > pageSize {
			raw = raw[:pageSize]
			page.Next = int64(raw[pageSize-1].Id)
			break
		}
		page.Missing = page.Missing || len(found) < len(ids)
		if !more {
			break
		}
		// Skip long contiguous gaps (e.g. retention up to a cutoff) with
		// one indexed seek, rather than paging through every expired ID.
		var next []int64
		if err = logs.Model(&Log{}).Where("id > ?", ids[len(ids)-1]).Order("id").Limit(1).Pluck("id", &next).Error; err != nil {
			return
		}
		if len(next) == 0 {
			page.Missing = true
			break
		}
		cursor = next[0] - 1
		page.Next = cursor
	}
	var keys []string
	for _, l := range raw {
		if key := tasks[int64(l.Id)]; key != "" {
			keys = append(keys, key)
		}
	}
	origins := map[string]string{}
	if len(keys) > 0 {
		var links []statementLink
		if err = db.Where("task_key IN ? AND row_id IN (?)", keys, visibleRows(db).Select("id").Where("kind = ?", "consume")).Limit(101).Find(&links).Error; err != nil {
			return
		}
		if len(links) > 0 && len(links) <= 100 {
			var originals []StatementRow
			var rowIDs []int64
			for _, l := range links {
				rowIDs = append(rowIDs, l.RowID)
			}
			if err = visibleRows(db).Select("id", "day").Where("id IN ?", rowIDs).Find(&originals).Error; err != nil {
				return
			}
			days := map[int64]string{}
			for _, o := range originals {
				days[o.ID] = o.Day
			}
			for _, l := range links {
				if _, ok := origins[l.TaskKey]; ok {
					origins[l.TaskKey] = ""
				} else {
					origins[l.TaskKey] = days[l.RowID]
				}
			}
		}
	}
	cache := statementPriceCache{}
	for _, l := range raw {
		_, v, _ := cache.read(l)
		item := StatementRow{Terms: r.Terms, StatementTotals: v}
		page.Items = append(page.Items, StatementDetail{ID: l.Id, At: l.CreatedAt, Request: l.RequestId, StatementTotals: v, OriginalDay: origins[tasks[int64(l.Id)]], NetUSD: item.Amount(false), BaseUSD: item.Amount(true)})
	}
	return
}

func ExportStatements(ctx context.Context, q StatementQuery, emit func(StatementProgress, []StatementRow) error) error {
	e := statements
	if e == nil {
		return errBusy
	}
	if err := e.acquire(ctx); err != nil {
		return err
	}
	defer e.work.Unlock()
	q.Day = ""
	q.After = 0
	opts := statementReadOptions()
	return e.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var s StatementProgress
		if err := tx.First(&s, 1).Error; err != nil {
			return err
		}
		s.Loss = max(s.Loss, lastStatementLoss.Load())
		for {
			if e.pressure() {
				return errBusy
			}
			list, err := q.fetch(tx, 250)
			if err != nil {
				return err
			}
			if err = emit(s, list.Rows); err != nil {
				return err
			}
			if list.Next == 0 {
				return nil
			}
			q.After = list.Next
			q.Day = list.NextDay
		}
	}, opts)
}

func (r StatementRow) Amount(before bool) string {
	v, ok := r.amountUSD(before)
	if !ok {
		return ""
	}
	return v.String()
}

func (r *StatementRow) amountUSD(before bool) (decimal.Decimal, bool) {
	if r.Terms.Unit <= 0 || before && r.UnknownBase > 0 {
		return decimal.Zero, false
	}
	v := decimal.NewFromInt(r.Quota)
	if before {
		v = r.Before
	}
	return v.Div(decimal.NewFromFloat(r.Terms.Unit)), true
}

type StatementPreview struct {
	From, To, Confirm, Net string
	Rows, Links            int64
	Committed              bool
}

func PurgeStatements(ctx context.Context, from, to, confirm string, actor int) (v StatementPreview, err error) {
	e := statements
	if e == nil {
		return v, errBusy
	}
	if err := e.acquire(ctx); err != nil {
		return v, err
	}
	defer e.work.Unlock()
	s, err := e.state(ctx)
	if err != nil {
		return v, err
	}
	q := StatementQuery{From: from, To: to}
	if !q.valid() || to > s.VerifiedDay || to >= statementDay(time.Now().Unix()) || actor <= 0 {
		return v, ErrStatementRange
	}
	v.From = from
	v.To = to
	db := e.db.WithContext(ctx)
	selected := func() *gorm.DB { return visibleRows(db).Where("day BETWEEN ? AND ?", from, to) }
	var groups []struct {
		Day                string
		RowsCount, Entries int64
	}
	if err = selected().Select("day, COUNT(*) AS rows_count, SUM(entries) AS entries").Group("day").Scan(&groups).Error; err != nil {
		return
	}
	if len(groups) == 0 {
		return v, ErrStatementRange
	}
	total := decimal.Zero
	known := true
	for {
		if e.pressure() {
			return v, errBusy
		}
		list, err := q.fetch(db, 250)
		if err != nil {
			return v, err
		}
		for _, r := range list.Rows {
			v.Rows++
			v.Links += r.Entries - r.Retired
			if r.Terms.Unit <= 0 {
				known = false
				continue
			}
			total = total.Add(decimal.NewFromInt(r.Quota).Div(decimal.NewFromFloat(r.Terms.Unit)))
		}
		if list.Next == 0 {
			break
		}
		q.After = list.Next
		q.Day = list.NextDay
	}
	if known {
		v.Net = total.String()
	}
	v.Confirm = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%d:%d:%v", actor, s.Revision, v))))
	if confirm == "" {
		return v, nil
	}
	if confirm != v.Confirm {
		return v, ErrStatementRange
	}
	now := time.Now().Unix()
	err = e.commit(ctx, s, func(tx *gorm.DB, p *StatementProgress) error {
		if e.pressure() {
			return errBusy
		}
		var audit []statementPurge
		for _, g := range groups {
			audit = append(audit, statementPurge{Day: g.Day, Operator: actor, At: now, Rows: g.RowsCount, Entries: g.Entries})
		}
		return tx.CreateInBatches(&audit, 100).Error
	})
	v.Committed = err == nil
	return
}
