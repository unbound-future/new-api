package openaicompat

import (
	"testing"

	"github.com/QuantumNous/new-api/dto"
	"github.com/stretchr/testify/require"
)

func TestResponsesResponseToChatPreservesCacheCreationInputTokens(t *testing.T) {
	resp := &dto.OpenAIResponsesResponse{
		CreatedAt: 1,
		Usage: &dto.Usage{
			InputTokens: 1510, OutputTokens: 20, TotalTokens: 1530,
			InputTokensDetails: &dto.InputTokenDetails{
				CachedTokens:             1200,
				CacheCreationInputTokens: 300,
			},
		},
	}

	_, usage, err := ResponsesResponseToChatCompletionsResponse(resp, "response-id")
	require.NoError(t, err)
	require.NotNil(t, usage)
	require.Equal(t, 1510, usage.PromptTokens)
	require.Equal(t, 20, usage.CompletionTokens)
	require.Equal(t, 1200, usage.PromptTokensDetails.CachedTokens)
	require.Equal(t, 300, usage.PromptTokensDetails.CacheCreationInputTokens)
	require.Equal(t, 300, usage.PromptTokensDetails.CacheCreationTokensTotal())
}
