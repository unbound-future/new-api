package model

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/glebarez/sqlite"
	"github.com/shopspring/decimal"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/driver/mysql"
	"gorm.io/driver/postgres"
	"gorm.io/gorm"
	"gorm.io/gorm/schema"
)

func TestStatementFacts(t *testing.T) {
	cache := statementPriceCache{}
	l := Log{Type: LogTypeConsume, PromptTokens: 100, Other: `{"admin_info":{"statement_unit":500000,"statement_fixed":false,"statement_special":false,"pre_round":"10.5"},"model_price":0,"model_ratio":4,"group_ratio":0.5,"user_group_ratio":0}`}
	terms, v, _ := cache.read(l)
	require.Zero(t, v.Free)
	require.Equal(t, "ratio", terms.Method)
	require.EqualValues(t, 8, terms.Rates["p"])
	require.Equal(t, "21", v.Before.String())
	legacy := terms
	o := NewLogOther()
	o.SetPublic("model_price", 0)
	o.SetPublic("model_ratio", 4)
	o.SetPublic("group_ratio", 0.5)
	o.SetPublic("user_group_ratio", 0)
	o.SetAdmin("statement_fixed", false)
	o.SetAdmin("statement_special", false)
	o.SetAdmin("pre_round", "10.5")
	l.Other = statementMetadata(nil, o, false).JSONString()
	terms, v, _ = cache.read(l)
	require.Equal(t, legacy, terms)
	require.Equal(t, "21", v.Before.String())
	l.Other = `{"admin_info":{"statement_unit":500000,"statement_success":true},"stream_status":{"status":"error"}}`
	_, v, _ = cache.read(l)
	require.Zero(t, v.Free)
	require.Zero(t, v.Calls)
	l.Other = `{"admin_info":{"statement_unit":500000,"statement_success":true,"input_excludes_cache":true},"cache_tokens":99,"cache_creation_tokens_1h":25}`
	_, v, _ = cache.read(l)
	require.EqualValues(t, 1, v.Free)
	require.EqualValues(t, 100, v.Input)
	require.EqualValues(t, 25, v.Writes)
}

func TestStatementLoad(t *testing.T) {
	use := 10
	e := &statementEngine{pressure: func() bool { return use >= 80 }, poolLoad: func() int { return use }}
	normal := e.batchLimit()
	use = 60
	loaded := e.batchLimit()
	require.Positive(t, loaded)
	require.Less(t, e.batchLimit(), normal)
	use = 80
	require.ErrorIs(t, e.cycle(t.Context(), 1), errBusy)
	use = 0
	ms := time.Now().UnixMilli()
	e.load.observe(ms, 6*time.Millisecond)
	require.Greater(t, e.batchLimit(), loaded)
	require.Less(t, e.batchLimit(), normal)
	e.load.observe(ms, 20*time.Millisecond)
	e.load.observe(ms+100, 20*time.Millisecond)
	require.Greater(t, e.load.pausedUntil.Load(), ms+100)
	var waits statementLoad
	waits.observeWait(ms, time.Second)
	require.Zero(t, waits.pausedUntil.Load())
	waits.observeWait(ms+200, time.Second+60*time.Millisecond)
	require.Greater(t, waits.pausedUntil.Load(), ms+200)
	waits.observeWait(ms+5000, 2*time.Second)
	require.Less(t, waits.pausedUntil.Load(), ms+5000)
}

func TestStatementMatrix(t *testing.T) {
	sockets := os.Getenv("BILLING_TEST_SOCKETS")
	for _, dialect := range []string{"sqlite", "postgres", "mysql"} {
		for _, split := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/separate=%t", dialect, split), func(t *testing.T) {
				if dialect != "sqlite" && sockets == "" {
					t.Skip("requires local test sockets")
				}
				var d gorm.Dialector
				kind := common.DatabaseTypeSQLite
				switch dialect {
				case "postgres":
					// Explicit index names are schema-wide on PostgreSQL.
					ns := fmt.Sprintf("stmt_test_%d", time.Now().UnixNano())
					d = postgres.Open("host=" + sockets + " port=56329 user=billing dbname=billing_test sslmode=disable search_path=" + ns)
					admin, err := gorm.Open(d)
					require.NoError(t, err)
					defer closeDB(admin)
					require.NoError(t, admin.Exec("CREATE SCHEMA "+ns).Error)
					defer func() { require.NoError(t, admin.Exec("DROP SCHEMA "+ns+" CASCADE").Error) }()
					kind = common.DatabaseTypePostgreSQL
				case "mysql":
					d = mysql.Open("root@unix(" + sockets + "/m.sock)/billing_test?parseTime=true&charset=utf8mb4")
					kind = common.DatabaseTypeMySQL
				default:
					d = sqlite.Open(filepath.Join(t.TempDir(), "test.db"))
				}
				mainType, logType := common.MainDatabaseType(), common.LogDatabaseType()
				defer func() { common.SetDatabaseTypes(mainType, logType); initCol() }()
				common.SetDatabaseTypes(kind, kind)
				initCol()
				db, err := gorm.Open(d, &gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: fmt.Sprintf("st%d_", time.Now().UnixNano()%1000000000)}})
				require.NoError(t, err)
				defer closeDB(db)
				versionSQL := "SELECT version()"
				if dialect == "sqlite" {
					versionSQL = "SELECT sqlite_version()"
				}
				var version string
				require.NoError(t, db.Raw(versionSQL).Scan(&version).Error)
				t.Log(version)
				main := db
				if split {
					if dialect == "sqlite" {
						d = sqlite.Open(filepath.Join(t.TempDir(), "main.db"))
					}
					main, err = gorm.Open(d, &gorm.Config{NamingStrategy: schema.NamingStrategy{TablePrefix: fmt.Sprintf("sm%d_", time.Now().UnixNano()%1000000000)}})
					require.NoError(t, err)
					defer closeDB(main)
				}
				require.NoError(t, db.AutoMigrate(&Log{}))
				ctx := context.Background()
				start := time.Date(2024, 11, 30, 23, 55, 0, 0, StatementZone).Unix()
				require.NoError(t, db.Create(&Log{Id: 1, Type: LogTypeConsume, CreatedAt: start}).Error)
				busy := false
				e := &statementEngine{db: main, logs: db, pressure: func() bool { return busy }}
				require.NoError(t, e.init(start))
				require.False(t, main.Migrator().HasColumn(&StatementRow{}, "unverified"))
				price := base64.StdEncoding.EncodeToString([]byte(`tier("std", p*8+c*40+cr*0.4+cc*10+cc12h*20)`))
				makeLog := func(i int) Log {
					return Log{Id: i, UserId: 7, Username: "test", ModelName: "m", CreatedAt: start + 30, Type: LogTypeConsume, PromptTokens: 120, CompletionTokens: 3, Quota: 12, Other: fmt.Sprintf(`{"admin_info":{"statement_unit":500000,"statement_success":true,"tier_before":20},"billing_source":"wallet","group_ratio":0.8,"user_group_ratio":0.6,"cache_tokens":10,"cache_creation_tokens":10,"cache_creation_tokens_5m":6,"cache_creation_tokens_12h":4,"expr_b64":"%s","matched_tier":"std"}`, price)}
				}
				var records []Log
				for i := 3; i <= 82; i++ {
					records = append(records, makeLog(i))
				}
				require.NoError(t, db.CreateInBatches(records, 25).Error)
				require.NoError(t, e.cycle(ctx, start+60))
				p, err := e.state(ctx)
				require.NoError(t, err)
				require.NoError(t, e.cycle(ctx, start+90))
				require.ErrorIs(t, e.commit(ctx, p, func(*gorm.DB, *StatementProgress) error { return nil }), errBusy)
				rows := func() []StatementRow {
					var rows []StatementRow
					require.NoError(t, main.Order("id").Find(&rows).Error)
					return rows
				}
				r := rows()
				require.Len(t, r, 1)
				require.EqualValues(t, 80, r[0].Calls)
				require.EqualValues(t, 8000, r[0].Input)
				require.EqualValues(t, 800, r[0].Writes)
				require.EqualValues(t, 320, r[0].Write12h)
				require.EqualValues(t, 20, r[0].Terms.Rates["cc12h"])
				require.EqualValues(t, 0.6, *r[0].Terms.Ratio)
				require.EqualValues(t, 960, r[0].Quota)
				require.Equal(t, "1600", r[0].Before.String())
				late := makeLog(2)
				require.NoError(t, db.Create(&late).Error)
				busy = true
				require.ErrorIs(t, e.cycle(ctx, start+95), errBusy)
				busy = false
				require.NoError(t, e.init(start+100))
				require.False(t, main.Migrator().HasColumn(&StatementRow{}, "unverified"))
				require.NoError(t, e.cycle(ctx, start+110))
				require.EqualValues(t, 81, rows()[0].Calls)
				p, err = e.state(ctx)
				require.NoError(t, err)
				fail := errors.New("interrupted")
				require.ErrorIs(t, e.commit(ctx, p, func(tx *gorm.DB, p *StatementProgress) error {
					require.NoError(t, applyStatementBatch(tx, []Log{makeLog(100)}, p))
					return fail
				}), fail)
				require.EqualValues(t, 81, rows()[0].Calls)
				require.NoError(t, db.Where("id BETWEEN 2 AND 21").Delete(&Log{}).Error)
				require.NoError(t, e.cycle(ctx, start+120))
				var n int64
				require.NoError(t, main.Model(&statementLink{}).Where("row_id > 0").Count(&n).Error)
				assert.EqualValues(t, 81, n, "log retention must not detach statement links")
				require.EqualValues(t, 81, rows()[0].Calls)
				require.NoError(t, db.Create(&late).Error)
				require.NoError(t, e.cycle(ctx, start+130))
				require.EqualValues(t, 81, rows()[0].Calls)
				old := statements
				statements = e
				defer func() { statements = old }()
				page, err := StatementDetails(ctx, r[0].ID, 0)
				require.NoError(t, err)
				require.Len(t, page.Items, 50)
				assert.True(t, page.Missing)
				detailJSON, err := common.Marshal(page)
				require.NoError(t, err)
				require.NotContains(t, string(detailJSON), "Unverified")
				assert.EqualValues(t, 81, page.Entries)
				assert.Equal(t, 2, page.Items[0].ID)
				assert.EqualValues(t, 70, page.Next)
				assert.NotContains(t, string(detailJSON), "Available")
				page, err = StatementDetails(ctx, r[0].ID, page.Next)
				require.NoError(t, err)
				require.Len(t, page.Items, 12)
				assert.Equal(t, 71, page.Items[0].ID)
				assert.Zero(t, page.Next)
				adjust := makeLog(83)
				adjust.CreatedAt = start + 300
				adjust.Quota = 3
				adjust.Type = LogTypeRefund
				adjust.Other = `{"admin_info":{"statement_unit":500000,"adjustment":true},"billing_source":"subscription"}`
				extra := adjust
				extra.Id = 84
				extra.Type = LogTypeConsume
				extra.Quota = 5
				free := makeLog(85)
				free.Quota = 0
				free.CreatedAt = start + 301
				free.Other = `{"admin_info":{"statement_unit":500000,"statement_success":true},"model_price":0}`
				changed := makeLog(86)
				changed.Other = `{"admin_info":{"statement_unit":500000},"group_ratio":0.2,"model_ratio":1,"model_price":-1}`
				require.NoError(t, db.Create(&[]Log{adjust, extra, free, changed}).Error)
				require.NoError(t, e.cycle(ctx, start+400))
				require.NoError(t, e.cycle(ctx, start+500))
				q := StatementQuery{From: statementDay(start), To: statementDay(start + 300)}
				_, err = PurgeStatements(ctx, q.From, q.From, "", 3)
				assert.ErrorIs(t, err, ErrStatementRange, "the overlap still includes yesterday")
				require.NoError(t, e.cycle(ctx, start+900))
				list, err := ListStatements(ctx, q)
				require.NoError(t, err)
				require.Len(t, list.Rows, 5)
				require.NotNil(t, list.Totals)
				require.Equal(t, "0.001972", list.Totals.NetUSD)
				require.Empty(t, list.Totals.BaseUSD)
				require.EqualValues(t, 83, list.Totals.Calls)
				require.Equal(t, start, list.Progress.Start)
				listJSON, err := common.Marshal(list)
				require.NoError(t, err)
				require.NotContains(t, string(listJSON), "Review")
				require.NotContains(t, string(listJSON), "Unverified")
				var total StatementTotals
				require.NoError(t, ExportStatements(ctx, q, func(s StatementProgress, b []StatementRow) error {
					cancelled, cancel := context.WithCancel(ctx)
					cancel()
					require.ErrorIs(t, e.cycle(cancelled, start+550), context.Canceled)
					_, blocked := PurgeStatements(cancelled, q.From, q.From, "", 3)
					require.ErrorIs(t, blocked, context.Canceled)
					for _, v := range b {
						total.add(v.StatementTotals)
						if v.Kind == "refund" {
							require.EqualValues(t, -3, v.Quota)
							require.Zero(t, v.Calls)
							require.Zero(t, v.Input)
						}
					}
					return nil
				}))
				require.EqualValues(t, 83, total.Calls)
				require.EqualValues(t, 1, total.Free)
				require.EqualValues(t, 81*12+12+5-3, total.Quota)
				_, err = PurgeStatements(ctx, q.From, q.To, "", 3)
				require.ErrorIs(t, err, ErrStatementRange)
				v, err := PurgeStatements(ctx, q.From, q.From, "", 3)
				require.NoError(t, err)
				require.EqualValues(t, 2, v.Rows)
				require.EqualValues(t, 82, v.Links)
				require.Equal(t, "0.001968", v.Net)
				_, err = PurgeStatements(ctx, q.From, q.From, v.Confirm, 2)
				require.ErrorIs(t, err, ErrStatementRange)
				v, err = PurgeStatements(ctx, q.From, q.From, v.Confirm, 3)
				require.NoError(t, err)
				require.True(t, v.Committed)
				list, err = ListStatements(ctx, q)
				require.NoError(t, err)
				require.Len(t, list.Rows, 3)
				require.Equal(t, "0.000004", list.Totals.NetUSD)
				require.NoError(t, e.init(start+910))
				require.NoError(t, e.cycle(ctx, start+920))
				require.Len(t, rows(), 3)
				require.NoError(t, db.Model(&Log{}).Count(&n).Error)
				require.EqualValues(t, 67, n)
				require.NoError(t, main.Model(&statementLink{}).Count(&n).Error)
				require.EqualValues(t, 3, n)
				// Restart after pressure while a full batch and a partial one wait.
				records = nil
				for i := 100; i < 2120; i++ {
					l := makeLog(i)
					l.CreatedAt = start + 620
					if i < 120 {
						l.CreatedAt = start + 29
					} // cleared dates must stay cleared
					records = append(records, l)
				}
				require.NoError(t, db.CreateInBatches(records, 25).Error)
				busy = true
				require.ErrorIs(t, e.cycle(ctx, start+950), errBusy)
				require.ErrorIs(t, ExportStatements(ctx, q, func(StatementProgress, []StatementRow) error { return fail }), errBusy)
				busy = false
				restarted := &statementEngine{db: main, logs: db, pressure: func() bool { return false }}
				require.NoError(t, restarted.init(start+900))
				require.NoError(t, restarted.cycle(ctx, start+1000))
				require.NoError(t, restarted.cycle(ctx, start+1300))
				require.Len(t, rows(), 4)
				require.EqualValues(t, 2000, rows()[3].Calls)
				require.EqualValues(t, 24000, rows()[3].Quota)
				require.EqualValues(t, 200000, rows()[3].Input)
				// Upgrade legacy rows that differ only by review, including
				// one retired log. No log replay can recover that entry.
				paid := rows()[3]
				type oldCount struct{ Unverified int64 }
				table := main.NamingStrategy.TableName("StatementRow")
				require.NoError(t, main.Table(table).Migrator().AddColumn(&oldCount{}, "Unverified"))
				require.True(t, main.Migrator().HasColumn(&StatementRow{}, "unverified"))
				zero := paid
				zero.ID, zero.Fingerprint = 0, "old-free"
				zero.StatementTotals = StatementTotals{Free: 2, Calls: 2, Entries: 2}
				zero.Retired = 1
				require.NoError(t, main.Create(&zero).Error)
				freeLog := makeLog(2120)
				freeLog.Quota, freeLog.CreatedAt = 0, start+720
				require.NoError(t, db.Create(&freeLog).Error)
				require.NoError(t, main.Create(&statementLink{LogID: 2120, RowID: zero.ID}).Error)
				encoded, err := common.Marshal(paid.Terms)
				require.NoError(t, err)
				for id, flag := range map[int64]string{paid.ID: "pending", zero.ID: "free"} {
					raw := fmt.Sprintf(`{"Review":%q,%s`, flag, encoded[1:])
					require.NoError(t, main.Model(&StatementRow{}).Where("id = ?", id).Updates(map[string]any{
						"terms": raw, "fingerprint": "legacy-" + flag, "unverified": 1,
					}).Error)
				}
				for range 2 {
					require.NoError(t, restarted.init(start+1500))
					require.False(t, main.Migrator().HasColumn(&StatementRow{}, "unverified"))
					require.True(t, main.Migrator().HasIndex(&StatementRow{}, "Fingerprint"))
					require.True(t, main.Migrator().HasIndex(&StatementRow{}, "idx_statement_day_id"))
					var saved string
					require.NoError(t, main.Model(&StatementRow{}).Where("id = ?", paid.ID).Pluck("terms", &saved).Error)
					require.NotContains(t, saved, "Review")
				}
				next := makeLog(2121)
				next.CreatedAt = start + 800
				require.NoError(t, db.Create(&next).Error)
				require.NoError(t, restarted.cycle(ctx, start+1600))
				updated := rows()
				require.Len(t, updated, 4)
				got := updated[3]
				require.Equal(t, paid.ID, got.ID)
				require.EqualValues(t, 2003, got.Calls)
				require.EqualValues(t, 2, got.Free)
				require.EqualValues(t, 24012, got.Quota)
				require.EqualValues(t, 1, got.Retired)
				require.NoError(t, main.Model(&statementLink{}).Where("row_id = ?", got.ID).Count(&n).Error)
				require.EqualValues(t, 2002, n)
				require.EqualValues(t, got.Entries, got.Retired+n)
				p, err = restarted.state(ctx)
				require.NoError(t, err)
				require.Equal(t, start, p.Start)
				t.Run("filtered totals across pages", func(t *testing.T) {
					filter := StatementQuery{From: q.To, To: q.To, Customer: "example", Model: "m", ChannelID: 9}
					sample := StatementRow{Day: q.To, Customer: "example", Model: "m", ChannelID: 9, Kind: "consume",
						Terms: StatementTerms{Unit: 500000}, StatementTotals: StatementTotals{
							Before: decimal.RequireFromString("10.25"), Quota: 8, Calls: 1, Input: 2, Output: 3,
						}}
					var samples []StatementRow
					for i := range 50 {
						sample.Fingerprint = fmt.Sprintf("filtered-%d", i)
						samples = append(samples, sample)
					}
					require.NoError(t, main.CreateInBatches(samples, 10).Error)
					for i, field := range []string{"customer", "model", "channel", "day", "purged"} {
						other := sample
						other.Fingerprint = fmt.Sprintf("outside-%d", i)
						switch field {
						case "customer":
							other.Customer = "other"
						case "model":
							other.Model = "other"
						case "channel":
							other.ChannelID++
						case "day":
							other.Day = statementDay(start + 86400*2)
						case "purged":
							other.Day = q.From
						}
						require.NoError(t, main.Create(&other).Error)
					}
					sample.Fingerprint = "refund"
					sample.Kind = "refund"
					sample.Terms.Unit = 1000000
					sample.StatementTotals = StatementTotals{Before: decimal.NewFromInt(-10), Quota: -5}
					require.NoError(t, main.Create(&sample).Error)
					busy = true
					first, err := ListStatements(ctx, filter)
					require.NoError(t, err)
					require.Len(t, first.Rows, 50)
					require.Nil(t, first.Totals)
					busy = false
					first, err = ListStatements(ctx, filter)
					require.NoError(t, err)
					require.Equal(t, &StatementSummary{Rows: 51, BaseUSD: "0.001015", NetUSD: "0.000795", Calls: 50, Input: 100, Output: 150}, first.Totals)
					filter.Day, filter.After = first.NextDay, first.Next
					busy = true
					last, err := ListStatements(ctx, filter)
					require.NoError(t, err)
					require.Len(t, last.Rows, 1)
					require.Equal(t, first.Totals, last.Totals)
					busy = false
					require.NoError(t, e.commit(ctx, p, func(tx *gorm.DB, _ *StatementProgress) error {
						return tx.Model(&sample).Updates(map[string]any{"unknown_base": 1, "unknown_input": 1, "quota": -4}).Error
					}))
					last, err = ListStatements(ctx, filter)
					require.NoError(t, err)
					require.NotNil(t, last.Totals)
					require.Equal(t, "0.000796", last.Totals.NetUSD)
					require.Empty(t, last.Totals.BaseUSD)
					require.True(t, last.Totals.UnknownInput)
					filter.Day, filter.After, filter.Kind = "", 0, "consume"
					only, err := ListStatements(ctx, filter)
					require.NoError(t, err)
					require.Equal(t, "0.001025", only.Totals.BaseUSD)
					require.Equal(t, "0.0008", only.Totals.NetUSD)
					filter.From = q.From
					only, err = ListStatements(ctx, filter)
					require.NoError(t, err)
					require.EqualValues(t, 50, only.Totals.Rows)
				})
				t.Run("midnight keeps the rolling overlap without a daily rewind", func(t *testing.T) {
					midnight := start + 300 + 86400
					high := makeLog(2200)
					high.ModelName, high.CreatedAt = "midnight", midnight-180
					require.NoError(t, db.Create(&high).Error)
					require.NoError(t, e.cycle(ctx, midnight-30))
					require.NoError(t, e.cycle(ctx, midnight+60))
					// Both logs commit out of order, but only one is in the overlap.
					recent, older := high, high
					recent.Id, recent.CreatedAt = 2199, midnight-61
					older.Id, older.CreatedAt = 2198, midnight-3600
					require.NoError(t, db.Create(&[]Log{recent, older}).Error)
					require.NoError(t, e.cycle(ctx, midnight+180))
					var linked []int64
					require.NoError(t, main.Model(&statementLink{}).Where("log_id >= ?", 2198).Order("log_id").Pluck("log_id", &linked).Error)
					assert.Equal(t, []int64{2199, 2200}, linked)
					// An old version may already have scheduled a rewind before an upgrade.
					require.NoError(t, main.Model(&StatementProgress{}).Where("id = ?", 1).Updates(map[string]any{
						"replay_at": midnight - 86400, "replay_until": midnight + 240, "replay_after": 2200,
					}).Error)
					require.NoError(t, restarted.init(midnight+300))
					require.NoError(t, restarted.cycle(ctx, midnight+300))
					var bill StatementRow
					require.NoError(t, main.Where("model = ?", high.ModelName).First(&bill).Error)
					assert.EqualValues(t, 2, bill.Calls)
					assert.EqualValues(t, 24, bill.Quota)
				})
				t.Run("expired log pages and batched purge leave no attached or orphaned receipts", func(t *testing.T) {
					day := statementDay(start + 300)
					require.NoError(t, db.Where("id BETWEEN ? AND ?", 120, 2119).Delete(&Log{}).Error)
					page, err := StatementDetails(ctx, got.ID, 0)
					require.NoError(t, err)
					require.Len(t, page.Items, 2)
					assert.Equal(t, 2120, page.Items[0].ID)
					assert.Equal(t, 2121, page.Items[1].ID)
					assert.True(t, page.Missing)
					assert.Zero(t, page.Next)
					require.NoError(t, db.Where("id >= ? AND id <= ?", 2120, 2121).Delete(&Log{}).Error)
					page, err = StatementDetails(ctx, got.ID, 0)
					require.NoError(t, err)
					assert.Empty(t, page.Items)
					assert.True(t, page.Missing)
					assert.Zero(t, page.Next)
					require.NoError(t, e.cycle(ctx, start+86400+1000))
					linkTable := main.NamingStrategy.TableName("StatementLink")
					var linkReads int
					require.NoError(t, main.Callback().Query().After("gorm:query").Register("test:idle_links", func(tx *gorm.DB) {
						if tx.Statement.Table == linkTable {
							linkReads++
						}
					}))
					defer func() { assert.NoError(t, main.Callback().Query().Remove("test:idle_links")) }()
					require.NoError(t, e.cycle(ctx, start+86400+1050))
					assert.Zero(t, linkReads, "idle worker must not poll old log links")
					t.Logf("idle link reads: %d", linkReads)
					v, err := PurgeStatements(ctx, day, day, "", 3)
					require.NoError(t, err)
					require.Greater(t, v.Links, int64(2000))
					_, err = PurgeStatements(ctx, day, day, v.Confirm, 3)
					require.NoError(t, err)
					_, err = StatementDetails(ctx, got.ID, 0)
					assert.ErrorIs(t, err, gorm.ErrRecordNotFound)
					busy = true
					require.ErrorIs(t, e.cycle(ctx, start+86400+1100), errBusy)
					busy = false
					require.NoError(t, restarted.cycle(ctx, start+86400+1200))
					assert.Positive(t, linkReads, "the same monitor observes the requested purge")
					require.NoError(t, main.Model(&statementLink{}).Count(&n).Error)
					assert.Zero(t, n)
					require.NoError(t, main.Model(&StatementRow{}).Where("day = ?", day).Count(&n).Error)
					assert.Zero(t, n)
					require.NoError(t, db.Model(&Log{}).Where("id = ?", 83).Count(&n).Error)
					assert.EqualValues(t, 1, n)
				})
			})
		}
	}
}
