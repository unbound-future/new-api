package dto

import (
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/stretchr/testify/require"
)

func TestInputTokenDetailsCacheCreationTokensTotal(t *testing.T) {
	tests := []struct {
		name    string
		details InputTokenDetails
		want    int
	}{
		{name: "cached creation", details: InputTokenDetails{CachedCreationTokens: 100}, want: 100},
		{name: "cache write", details: InputTokenDetails{CacheWriteTokens: 200}, want: 200},
		{name: "cache creation input", details: InputTokenDetails{CacheCreationInputTokens: 300}, want: 300},
		{name: "aliases use maximum", details: InputTokenDetails{CachedCreationTokens: 100, CacheWriteTokens: 250, CacheCreationInputTokens: 300}, want: 300},
		{name: "negative values clamp", details: InputTokenDetails{CachedCreationTokens: -1, CacheWriteTokens: -2, CacheCreationInputTokens: -3}, want: 0},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			require.Equal(t, tt.want, tt.details.CacheCreationTokensTotal())
		})
	}
}

func TestCacheCreationInputTokensJSONRoundTrip(t *testing.T) {
	raw := []byte(`{"prompt_tokens":1510,"completion_tokens":20,"total_tokens":1530,"prompt_tokens_details":{"cached_tokens":1200,"cache_creation_input_tokens":300}}`)
	var usage Usage
	require.NoError(t, common.Unmarshal(raw, &usage))
	require.Equal(t, 300, usage.PromptTokensDetails.CacheCreationInputTokens)
	require.Equal(t, 300, usage.PromptTokensDetails.CacheCreationTokensTotal())

	encoded, err := common.Marshal(usage)
	require.NoError(t, err)
	var again Usage
	require.NoError(t, common.Unmarshal(encoded, &again))
	require.Equal(t, 300, again.PromptTokensDetails.CacheCreationInputTokens)
	require.Equal(t, 300, again.PromptTokensDetails.CacheCreationTokensTotal())
}

func TestInputTokenDetailsMergeCacheCreationFromDoesNotAddAliases(t *testing.T) {
	details := InputTokenDetails{CachedCreationTokens: 100, CacheWriteTokens: 250}
	details.MergeCacheCreationFrom(InputTokenDetails{
		CachedCreationTokens:     80,
		CacheWriteTokens:         200,
		CacheCreationInputTokens: 300,
	})

	require.Equal(t, 100, details.CachedCreationTokens)
	require.Equal(t, 250, details.CacheWriteTokens)
	require.Equal(t, 300, details.CacheCreationInputTokens)
	require.Equal(t, 300, details.CacheCreationTokensTotal())
}
