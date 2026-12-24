package model

import (
	"context"
	"sync/atomic"
	"time"
)

// Measure the gateway's own tail, not time waiting for upstream generation.
// Only slow requests touch shared counters. Never call the DB from this path.
type statementLoad struct {
	slowUntil, pausedUntil atomic.Int64
	lastStall              atomic.Int64
	waitMS, sampleAt       atomic.Int64
}

// Database/sql reports cumulative wait. Ignore stale deltas across idle
// periods and only sample from the background, including export/purge pages.
func (l *statementLoad) observeWait(now int64, waited time.Duration) {
	prev := l.sampleAt.Load()
	if now-prev < 100 || !l.sampleAt.CompareAndSwap(prev, now) {
		return
	}
	delta := waited.Milliseconds() - l.waitMS.Swap(waited.Milliseconds())
	if prev == 0 || now-prev > 2000 {
		return
	}
	if delta >= 10 {
		l.slowUntil.Store(now + 1000)
	}
	if delta >= 50 {
		l.pausedUntil.Store(now + 1500)
	}
}

func ObserveStatementSettlement(start time.Time) {
	if statements != nil {
		now := time.Now()
		statements.load.observe(now.UnixMilli(), now.Sub(start))
	}
}

func (l *statementLoad) observe(ms int64, elapsed time.Duration) {
	if elapsed < 5*time.Millisecond {
		return
	}
	l.slowUntil.Store(ms + 1000)
	if elapsed >= 15*time.Millisecond {
		last := l.lastStall.Swap(ms)
		if last != 0 && ms-last < 250 {
			l.pausedUntil.Store(ms + 1500)
		}
	}
}

// Heavy jobs are serialized per gateway; the revision check and row lock
// still protect writers across processes. Wait outside all DB transactions.
func (e *statementEngine) acquire(ctx context.Context) error {
	if e.pressure() {
		return errBusy
	}
	if e.work.TryLock() {
		return nil
	}
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	limit := time.NewTimer(3 * time.Second)
	defer limit.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-limit.C:
			return errBusy
		case <-tick.C:
			if e.pressure() {
				return errBusy
			}
			if e.work.TryLock() {
				return nil
			}
		}
	}
}

// Merge more deltas per row when idle; use short transactions under load.
func (e *statementEngine) batchLimit() int {
	if e.pressure() {
		return 0
	}
	if e.poolLoad != nil && e.poolLoad() >= 50 {
		return 500
	}
	// A transient latency spike alone should not increase write frequency
	// beyond the old fixed 500-row batches.
	if e.load.slowUntil.Load() > time.Now().UnixMilli() {
		return 1000
	}
	return 2000
}
