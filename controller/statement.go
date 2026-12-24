package controller

import (
	"context"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	"github.com/gin-gonic/gin"
)

func statementReply(c *gin.Context, data any, err error) {
	if !model.StatementsEnabled() {
		c.AbortWithStatus(http.StatusNotFound)
		return
	}
	if err == nil {
		common.ApiSuccess(c, data)
		return
	}
	if errors.Is(err, model.ErrStatementRange) {
		common.ApiErrorStatus(c, 400, model.ErrStatementRange)
		return
	}
	common.ApiErrorStatus(c, 503, errors.New("statement unavailable; retry or refresh preview"))
}
func GetStatements(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
	defer cancel()
	var q model.StatementQuery
	if c.ShouldBindQuery(&q) != nil {
		statementReply(c, nil, model.ErrStatementRange)
		return
	}
	list, err := model.ListStatements(ctx, q)
	statementReply(c, list, err)
}
func GetStatementDetails(c *gin.Context) {
	ctx, cancel := context.WithTimeout(c.Request.Context(), 5*time.Second)
	defer cancel()
	var q struct {
		ID    int64 `form:"id"`
		After int64 `form:"after"`
	}
	if c.ShouldBindQuery(&q) != nil {
		statementReply(c, nil, model.ErrStatementRange)
		return
	}
	page, err := model.StatementDetails(ctx, q.ID, q.After)
	statementReply(c, page, err)
}
func ClearStatements(c *gin.Context) {
	var in struct{ From, To, Confirm string }
	if c.ContentType() != "application/json" || c.ShouldBindJSON(&in) != nil {
		statementReply(c, nil, model.ErrStatementRange)
		return
	}
	ctx, cancel := context.WithTimeout(c.Request.Context(), 15*time.Second)
	defer cancel()
	result, err := model.PurgeStatements(ctx, in.From, in.To, in.Confirm, c.GetInt("id"))
	statementReply(c, result, err)
}

func csvStatementText(s string) string {
	trimmed := strings.TrimSpace(s)
	if trimmed != "" && strings.ContainsAny(trimmed[:1], "=+-@") {
		return "'" + s
	}
	return s
}
func statementTimestamp(ts int64) string {
	if ts == 0 {
		return ""
	}
	return time.Unix(ts, 0).In(model.StatementZone).Format(time.RFC3339)
}

const statementHeader = "Date (UTC+8),Customer,User group,Usage group,Channel tag,Channel,Origin,Model,Token,Method,Tier,Input,Output,Read,Write,Calls,Before USD,Ratio,Net USD,Input/M,Output/M,Read/M,Write/M,Kind,Source,Free,Entries,Write5m,Write1h,Write12h,Write5m/M,Write1h/M,Write12h/M,Price/request,Confirmed wallet USD,Subscription billed USD,Quota,Unit,Special ratio,User ID,Channel ID,Token ID,Activated,Updated,Possible loss"

func statementRecord(s model.StatementProgress, r model.StatementRow) []string {
	t := r.Terms
	rate := func(k string) string {
		if t.Method == "request" && k != "fixed" || t.Method != "request" && k == "fixed" {
			return "N/A"
		}
		if n, ok := t.Rates[k]; ok {
			return fmt.Sprint(n)
		}
		return ""
	}
	ratio := ""
	if t.Ratio != nil {
		ratio = fmt.Sprint(*t.Ratio)
	}
	input := fmt.Sprint(r.Input)
	if r.UnknownInput > 0 {
		input = ""
	}
	tier := t.Tier
	if t.Estimate {
		tier += " (estimate)"
	}
	source := t.Source
	wallet, subscription := "", ""
	if source == "subscription" {
		wallet = "0"
		subscription = r.Amount(false)
	}
	return []string{
		r.Day, csvStatementText(r.Customer), csvStatementText(t.UserGroup), csvStatementText(t.UseGroup), csvStatementText(t.Tag), csvStatementText(t.Channel), csvStatementText(t.Origin), csvStatementText(r.Model), csvStatementText(t.Token), t.Method, csvStatementText(tier),
		input, fmt.Sprint(r.Output), fmt.Sprint(r.Reads), fmt.Sprint(r.Writes), fmt.Sprint(r.Calls), r.Amount(true), ratio, r.Amount(false), rate("p"), rate("c"), rate("cr"), rate("cc"),
		r.Kind, source, fmt.Sprint(r.Free), fmt.Sprint(r.Entries), fmt.Sprint(r.Write5m), fmt.Sprint(r.Write1h), fmt.Sprint(r.Write12h), rate("cc5m"), rate("cc1h"), rate("cc12h"), rate("fixed"), wallet, subscription, fmt.Sprint(r.Quota), fmt.Sprint(t.Unit), fmt.Sprint(t.Special), fmt.Sprint(t.UserID), fmt.Sprint(t.ChannelID), fmt.Sprint(t.TokenID), statementTimestamp(s.Start), statementTimestamp(s.Last), statementTimestamp(s.Loss),
	}
}

// Spool a bounded snapshot before sending the first byte. Cancellation, a
// pressure signal or a DB error cannot turn a partial CSV into a valid export.
func ExportStatements(c *gin.Context) {
	var q model.StatementQuery
	if c.ShouldBindQuery(&q) != nil {
		statementReply(c, nil, model.ErrStatementRange)
		return
	}
	f, err := os.CreateTemp("", "statements-*.csv")
	if err != nil {
		statementReply(c, nil, err)
		return
	}
	defer os.Remove(f.Name())
	defer f.Close()
	ctx, cancel := context.WithTimeout(c.Request.Context(), 90*time.Second)
	defer cancel()
	w := csv.NewWriter(f)
	err = w.Write(strings.Split(statementHeader, ","))
	if err != nil {
		statementReply(c, nil, err)
		return
	}
	err = model.ExportStatements(ctx, q, func(s model.StatementProgress, rows []model.StatementRow) error {
		for _, r := range rows {
			if err := w.Write(statementRecord(s, r)); err != nil {
				return err
			}
		}
		w.Flush()
		if err := w.Error(); err != nil {
			return err
		}
		size, err := f.Seek(0, io.SeekCurrent)
		if err != nil {
			return err
		}
		if size > 128<<20 {
			return errors.New("export too large")
		}
		return nil
	})
	if err != nil {
		statementReply(c, nil, err)
		return
	}
	c.Header("Content-Disposition", "attachment; filename=statements.csv")
	c.Header("Content-Type", "text/csv; charset=utf-8")
	http.ServeContent(c.Writer, c.Request, "statements.csv", time.Time{}, f)
}
