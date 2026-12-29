package discovery

import "testing"

func TestParseAgyModelsOutput(t *testing.T) {
	raw := `Fetching models...
gemini-2.5-flash	Gemini 2.5 Flash
claude-sonnet-4.5  Claude Sonnet 4.5
invalid model with spaces
gemini-2.5-flash	Duplicate
`
	models := ParseAgyModelsOutput(raw)
	if len(models) != 2 {
		t.Fatalf("expected 2 unique models, got %d: %+v", len(models), models)
	}
	if models[0].ID != "gemini-2.5-flash" || !models[0].IsDefault {
		t.Fatalf("unexpected first model: %+v", models[0])
	}
	if models[1].ID != "claude-sonnet-4.5" || models[1].Label != "Claude Sonnet 4.5" {
		t.Fatalf("unexpected second model: %+v", models[1])
	}
}
