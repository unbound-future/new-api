package model

import (
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"net/url"
	"sync/atomic"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/pkg/billingexpr"
	"github.com/expr-lang/expr/ast"
	"github.com/expr-lang/expr/parser"
	"github.com/gin-gonic/gin"
	"github.com/shopspring/decimal"
)

var statementsOn atomic.Bool
var lastStatementLoss atomic.Int64

func StatementsEnabled() bool { return statementsOn.Load() }

// Compact, versioned admin-only snapshot. Pointers preserve explicit false
// (notably a zero special ratio) versus an absent pricing signal.
type statementSnapshot struct {
	Unit      float64 `json:"u"`
	UserGroup string  `json:"g,omitempty"`
	Channel   string  `json:"c,omitempty"`
	Tag       string  `json:"t,omitempty"`
	Host      string  `json:"h,omitempty"`
	Fixed     *bool   `json:"f,omitempty"`
	Special   *bool   `json:"s,omitempty"`
	Success   *bool   `json:"ok,omitempty"`
	PreRound  string  `json:"p,omitempty"`
}

// Only enrich the existing admin projection. Never store a URL path, credentials,
// request body or a second copy of the raw log in the statement tables.
func statementMetadata(c *gin.Context, o *LogOther, adjust bool) *LogOther {
	if o == nil {
		o = NewLogOther()
	}
	s := statementSnapshot{Unit: common.QuotaPerUnit}
	if v, ok := o.adminInfo["statement_fixed"].(bool); ok {
		s.Fixed = &v
		delete(o.adminInfo, "statement_fixed")
	}
	if v, ok := o.adminInfo["statement_special"].(bool); ok {
		s.Special = &v
		delete(o.adminInfo, "statement_special")
	}
	if v, ok := o.adminInfo["statement_success"].(bool); ok {
		s.Success = &v
		delete(o.adminInfo, "statement_success")
	}
	if v, ok := o.adminInfo["pre_round"].(string); ok {
		s.PreRound = v
		delete(o.adminInfo, "pre_round")
	}
	if adjust {
		o.SetAdmin("adjustment", true)
	}
	if c != nil {
		s.UserGroup = common.GetContextKeyString(c, constant.ContextKeyUserGroup)
		s.Channel = common.GetContextKeyString(c, constant.ContextKeyChannelName)
		s.Tag = common.GetContextKeyString(c, constant.ContextKeyStatementTag)
		raw := common.GetContextKeyString(c, constant.ContextKeyChannelBaseUrl)
		if u, err := url.Parse(raw); err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" {
			s.Host = u.Host
		}
	}
	o.SetAdmin("bill1", s)
	return o
}

type statementOther struct {
	Admin struct {
		Snapshot      *statementSnapshot `json:"bill1"`
		Fixed         *bool              `json:"statement_fixed"`
		Special       *bool              `json:"statement_special"`
		Unit          float64            `json:"statement_unit"`
		UserGroup     string             `json:"customer_group"`
		Tag           string             `json:"channel_tag"`
		Channel       string             `json:"channel_name"`
		Host          string             `json:"origin"`
		Excludes      bool               `json:"input_excludes_cache"`
		Success       *bool              `json:"statement_success"`
		Error         bool               `json:"settle_error"`
		Adjust        bool               `json:"adjustment"`
		Estimate      bool               `json:"tier_estimate"`
		Platform      string             `json:"task_platform"`
		Failed        bool               `json:"task_failed"`
		TaskSucceeded bool               `json:"task_succeeded"`
		TierBefore    *float64           `json:"tier_before"`
		PreRound      string             `json:"pre_round"`
		Tool          float64            `json:"tool_quota"`
	} `json:"admin_info"`
	Mode       string   `json:"billing_mode"`
	Source     string   `json:"billing_source"`
	Tier       string   `json:"matched_tier"`
	Expr       string   `json:"expr_b64"`
	Fixed      *float64 `json:"fixed_price"`
	ModelPrice *float64 `json:"model_price"`
	Ratio      *float64 `json:"group_ratio"`
	Special    *float64 `json:"user_group_ratio"`
	Input      *float64 `json:"model_ratio"`
	Output     *float64 `json:"completion_ratio"`
	Cache      *float64 `json:"cache_ratio"`
	Write      *float64 `json:"cache_creation_ratio"`
	W5         *float64 `json:"cache_creation_ratio_5m"`
	W1         *float64 `json:"cache_creation_ratio_1h"`
	W12        *float64 `json:"cache_creation_ratio_12h"`
	Claude     bool     `json:"claude"`
	Read       int64    `json:"cache_tokens"`
	Written    int64    `json:"cache_write_tokens"`
	Creation   int64    `json:"cache_creation_tokens"`
	M5         int64    `json:"cache_creation_tokens_5m"`
	H1         int64    `json:"cache_creation_tokens_1h"`
	H12        int64    `json:"cache_creation_tokens_12h"`
	Task       bool     `json:"is_task"`
	TaskID     string   `json:"task_id"`
	Violation  bool     `json:"violation_fee"`
	Stream     struct {
		Status string `json:"status"`
	} `json:"stream_status"`
	Rules []billingexpr.RequestRuleTrace `json:"request_rules"`
}

// Field names also define the statement API and CSV schema.
type StatementTerms struct {
	Customer, UserGroup, UseGroup, Tag, Channel, Origin, Model, Token string
	UserID, ChannelID, TokenID                                        int
	Kind, Source, Method, Tier                                        string
	Estimate, Special                                                 bool
	Ratio                                                             *float64
	Unit                                                              float64
	Rates                                                             map[string]float64
	Rule                                                              string
}
type StatementTotals struct {
	Input, Output, Reads, Writes, Write5m, Write1h, Write12h, Calls, Free, Entries, Quota int64
	UnknownInput, UnknownBase                                                             int64
	Before                                                                                decimal.Decimal `gorm:"type:varchar(96)"`
}

func (s *StatementTotals) add(v StatementTotals) {
	s.Input += v.Input
	s.Output += v.Output
	s.Reads += v.Reads
	s.Writes += v.Writes
	s.Write5m += v.Write5m
	s.Write1h += v.Write1h
	s.Write12h += v.Write12h
	s.Calls += v.Calls
	s.Free += v.Free
	s.Entries += v.Entries
	s.Quota += v.Quota
	s.UnknownInput += v.UnknownInput
	s.UnknownBase += v.UnknownBase
	s.Before = s.Before.Add(v.Before)
}

// Only recognize unambiguous linear leaves. This is an offline display parser,
// never an evaluator; custom formulae must not silently acquire invented prices.
func statementRates(encoded, tier string) map[string]float64 {
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || len(raw) > 65536 {
		return nil
	}
	_, body := billingexpr.ParseExprVersion(string(raw))
	tree, err := parser.Parse(body)
	if err != nil {
		return nil
	}
	var leaf ast.Node
	matches := 0
	var walk func(ast.Node)
	walk = func(n ast.Node) {
		switch x := n.(type) {
		case *ast.ConditionalNode:
			walk(x.Exp1)
			walk(x.Exp2)
		case *ast.CallNode:
			f, ok := x.Callee.(*ast.IdentifierNode)
			if !ok || f.Value != "tier" || len(x.Arguments) != 2 {
				return
			}
			label, ok := x.Arguments[0].(*ast.StringNode)
			if ok && label.Value == tier {
				matches++
				leaf = x.Arguments[1]
			}
		}
	}
	walk(tree.Node)
	if matches != 1 {
		return nil
	}
	rates := map[string]float64{}
	var collect func(ast.Node) bool
	collect = func(n ast.Node) bool {
		x, ok := n.(*ast.BinaryNode)
		if !ok {
			return false
		}
		if x.Operator == "+" {
			return collect(x.Left) && collect(x.Right)
		}
		if x.Operator != "*" {
			return false
		}
		name, ok := x.Left.(*ast.IdentifierNode)
		num := x.Right
		if !ok {
			name, ok = x.Right.(*ast.IdentifierNode)
			num = x.Left
		}
		if !ok {
			return false
		}
		var price float64
		switch v := num.(type) {
		case *ast.IntegerNode:
			price = float64(v.Value)
		case *ast.FloatNode:
			price = v.Value
		default:
			return false
		}
		rates[name.Value] += price
		return true
	}
	if !collect(leaf) {
		return nil
	}
	p, hasInput := rates["p"]
	if !hasInput {
		return rates
	}
	if _, ok := rates["cr"]; !ok {
		rates["cr"] = p
	}
	if _, ok := rates["cc"]; !ok {
		rates["cc"] = p
	}
	if _, ok := rates["cc1h"]; !ok {
		rates["cc1h"] = rates["cc"] * 1.6
	}
	if _, ok := rates["cc12h"]; !ok {
		rates["cc12h"] = rates["cc"] * 2
	}
	rates["cc5m"] = rates["cc"]
	return rates
}

// The worker caches parsed tiers for one bounded batch only.
type statementPriceCache map[[2]string]map[string]float64

func (cache statementPriceCache) read(l Log) (StatementTerms, StatementTotals, string) {
	var o statementOther
	bad := common.UnmarshalJsonStr(l.Other, &o) != nil
	a := o.Admin
	if s := a.Snapshot; s != nil {
		a.Unit, a.UserGroup, a.Channel, a.Tag, a.Host = s.Unit, s.UserGroup, s.Channel, s.Tag, s.Host
		a.Fixed, a.Special, a.Success, a.PreRound = s.Fixed, s.Special, s.Success, s.PreRound
	}
	t := StatementTerms{Customer: l.Username, UserID: l.UserId, UserGroup: a.UserGroup, UseGroup: l.Group, Tag: a.Tag, Channel: a.Channel, ChannelID: l.ChannelId, Origin: a.Host, Model: l.ModelName, Token: l.TokenName, TokenID: l.TokenId, Kind: "consume", Source: o.Source, Method: "unknown", Tier: o.Tier, Estimate: a.Estimate && o.Expr != "", Ratio: o.Ratio, Unit: a.Unit}
	if t.Source != "wallet" && t.Source != "subscription" {
		t.Source = "unknown"
	}
	if o.Special != nil && *o.Special >= 0 && (a.Special == nil || *a.Special) {
		t.Ratio = o.Special
		t.Special = true
	}
	v := StatementTotals{Quota: int64(l.Quota), Entries: 1}
	switch {
	case l.Type == LogTypeRefund:
		t.Kind = "refund"
		v.Quota = -v.Quota
	case a.Adjust:
		t.Kind = "supplement"
	default:
		v.Reads = o.Read
		v.Writes = max(o.Written, o.Creation, o.M5+o.H1+o.H12)
		v.Write5m = o.M5
		v.Write1h = o.H1
		v.Write12h = o.H12
		v.Input = int64(l.PromptTokens)
		v.Output = int64(l.CompletionTokens)
		if !a.Excludes && !o.Claude {
			v.Input -= v.Reads + v.Writes
		}
		if v.Input < 0 || bad {
			v.UnknownInput = 1
			v.Input = 0
		}
		// A price, token count or pending asynchronous task alone is not
		// evidence that a free request finished successfully.
		ok := o.Stream.Status == "ok" || o.Task && a.TaskSucceeded
		if a.Success != nil {
			ok = *a.Success
		}
		if o.Stream.Status == "error" || a.Failed || o.Violation || a.Error {
			ok = false
		}
		if ok || l.Quota != 0 {
			v.Calls = 1
			if l.Quota == 0 {
				v.Free = 1
			}
		}
	}
	if o.Expr != "" {
		t.Method = "expression"
		key := [2]string{o.Expr, o.Tier}
		if _, found := cache[key]; !found {
			cache[key] = statementRates(o.Expr, o.Tier)
		}
		t.Rates = cache[key]
		if o.Fixed != nil {
			t.Method = "request"
			t.Rates = map[string]float64{"fixed": *o.Fixed}
		}
		rule := o.Expr
		for _, r := range o.Rules {
			if r.Matched {
				rule += fmt.Sprintf(":%g", r.Multiplier)
			}
		}
		t.Rule = fmt.Sprintf("%x", sha256.Sum256([]byte(rule)))
	} else if o.ModelPrice != nil && *o.ModelPrice >= 0 && (a.Fixed != nil && *a.Fixed || a.Fixed == nil && (*o.ModelPrice > 0 || o.Input == nil)) {
		t.Method = "request"
		t.Rates = map[string]float64{"fixed": *o.ModelPrice}
	} else if o.Input != nil && t.Unit > 0 {
		t.Method = "ratio"
		p := *o.Input * 1e6 / t.Unit
		t.Rates = map[string]float64{"p": p}
		for k, f := range map[string]*float64{"c": o.Output, "cr": o.Cache, "cc": o.Write, "cc5m": o.W5, "cc1h": o.W1, "cc12h": o.W12} {
			if f != nil {
				t.Rates[k] = decimal.NewFromFloat(p).Mul(decimal.NewFromFloat(*f)).InexactFloat64()
			}
		}
	}
	switch {
	case a.TierBefore != nil && a.Tool == 0:
		v.Before = decimal.NewFromFloat(*a.TierBefore)
	case a.TierBefore != nil && t.Ratio != nil && *t.Ratio > 0:
		v.Before = decimal.NewFromFloat(*a.TierBefore).Add(decimal.NewFromFloat(a.Tool).Div(decimal.NewFromFloat(*t.Ratio)))
	case a.PreRound != "" && t.Ratio != nil && *t.Ratio > 0:
		if amount, err := decimal.NewFromString(a.PreRound); err == nil {
			v.Before = amount.Div(decimal.NewFromFloat(*t.Ratio))
		} else {
			v.UnknownBase = 1
		}
	case t.Ratio != nil && *t.Ratio == 1:
		v.Before = decimal.NewFromInt(v.Quota)
	default:
		v.UnknownBase = 1
	}
	task := ""
	if o.TaskID != "" && a.Platform != "" {
		task = fmt.Sprintf("%x", sha256.Sum256([]byte(fmt.Sprintf("%d:%s:%s", l.UserId, a.Platform, o.TaskID))))
	}
	return t, v, task
}
