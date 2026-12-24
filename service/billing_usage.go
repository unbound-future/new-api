package service

import (
	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
)

// Scale only the canonical billing copy. Raw provider usage, routing statistics
// and upstream performance measurements must continue to reflect actual tokens.
func doubleTokenCounts(info *relaycommon.RelayInfo, counts ...*int) {
	for _, n := range counts {
		if n == nil {
			continue
		}
		scaled, clamp := common.QuotaFromFloatChecked(float64(max(0, *n)) * 2)
		noteQuotaClamp(info, clamp)
		*n = scaled
	}
}

func doubleTokenDetails(info *relaycommon.RelayInfo, in *dto.InputTokenDetails, out *dto.OutputTokenDetails) {
	*in = in.Clone()
	doubleTokenCounts(info, &in.CachedTokens, &in.CachedCreationTokens, &in.CacheWriteTokens,
		&in.CacheCreationInputTokens, &in.TextTokens, &in.AudioTokens, &in.ImageTokens,
		&out.TextTokens, &out.AudioTokens, &out.ImageTokens, &out.ReasoningTokens)
	if cached := in.CachedTokensDetails; cached != nil {
		doubleTokenCounts(info, cached.TextTokens, cached.AudioTokens, cached.ImageTokens)
	}
	if writes := in.CacheWriteTokensDetails; writes != nil {
		doubleTokenCounts(info, &writes.TTL30mTokens, &writes.TTL12hTokens)
	}
}

func doubledBillingUsage(info *relaycommon.RelayInfo, usage *dto.Usage) *dto.Usage {
	u := *usage
	doubleTokenCounts(info, &u.PromptTokens, &u.CompletionTokens, &u.TotalTokens,
		&u.InputTokens, &u.OutputTokens, &u.PromptCacheHitTokens,
		&u.ClaudeCacheCreation5mTokens, &u.ClaudeCacheCreation1hTokens)
	doubleTokenDetails(info, &u.PromptTokensDetails, &u.CompletionTokenDetails)
	// OpenRouter uses cost to infer missing cache writes; keep the same scale.
	if cost, ok := u.Cost.(float64); ok {
		u.Cost = cost * 2
	}
	return &u
}

func doubledRealtimeUsage(info *relaycommon.RelayInfo, usage *dto.RealtimeUsage) *dto.RealtimeUsage {
	u := *usage
	doubleTokenCounts(info, &u.InputTokens, &u.OutputTokens, &u.TotalTokens)
	doubleTokenDetails(info, &u.InputTokenDetails, &u.OutputTokenDetails)
	return &u
}

const (
	usageBillingPathLocal              = "local"
	usageBillingPathUpstream           = "upstream"
	usageBillingPathOpenAI             = "billing-usage-openai"
	usageBillingPathOpenAIEstimated    = "billing-usage-openai-estimated"
	usageBillingPathAnthropic          = "billing-usage-anthropic"
	usageBillingPathAnthropicEstimated = "billing-usage-anthropic-estimated"
	usageBillingPathGemini             = "billing-usage-gemini"
	usageBillingPathGeminiEstimated    = "billing-usage-gemini-estimated"
)

func effectiveBillingUsage(usage *dto.Usage) *dto.Usage {
	if billingUsage, ok := usageFromBillingUsage(usage); ok {
		return billingUsage
	}
	return usage
}

func usageBillingPathForLog(isLocalCountTokens bool, usage *dto.Usage) string {
	effectiveUsage, ok := usageFromBillingUsage(usage)
	if !ok {
		if isLocalCountTokens {
			return usageBillingPathLocal
		}
		return usageBillingPathUpstream
	}

	switch effectiveUsage.UsageSemantic {
	case dto.BillingUsageSemanticOpenAI:
		if usage.BillingUsage.Estimated {
			return usageBillingPathOpenAIEstimated
		}
		return usageBillingPathOpenAI
	case dto.BillingUsageSemanticAnthropic:
		if usage.BillingUsage.Estimated {
			return usageBillingPathAnthropicEstimated
		}
		return usageBillingPathAnthropic
	case dto.BillingUsageSemanticGemini:
		if usage.BillingUsage.Estimated {
			return usageBillingPathGeminiEstimated
		}
		return usageBillingPathGemini
	}

	return usageBillingPathUpstream
}

func appendUsageBillingPathForLog(other *model.LogOther, isLocalCountTokens bool, usage *dto.Usage) {
	if other == nil {
		return
	}
	other.SetAdmin("usage_billing_path", usageBillingPathForLog(isLocalCountTokens, usage))
}

func usageFromBillingUsage(usage *dto.Usage) (*dto.Usage, bool) {
	if usage == nil || usage.BillingUsage == nil {
		return nil, false
	}
	return usage.BillingUsage.CanonicalUsage()
}
