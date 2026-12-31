package runner

import (
	"strings"
	"testing"
)

func TestBuildSanitizedEnvStripsSecrets(t *testing.T) {
	in := []string{
		"PATH=/usr/bin",
		"HOME=/home/user",
		"SMTP_PASS=secret",
		"GMAIL_APP_PASSWORD=secret",
		"DEVICE_TOKEN=jhb_123",
		"FIREBASE_SERVICE_ACCOUNT_JSON={}",
		"VERCEL_TOKEN=abc",
		"GITHUB_TOKEN=ghp_abc",
	}
	got := BuildSanitizedEnv(in)
	joined := strings.Join(got, "\n")
	if !strings.Contains(joined, "PATH=/usr/bin") || !strings.Contains(joined, "HOME=/home/user") {
		t.Fatalf("expected PATH and HOME preserved, got: %v", got)
	}
	for _, bad := range []string{"SMTP_PASS", "GMAIL_APP_PASSWORD", "DEVICE_TOKEN", "FIREBASE_SERVICE_ACCOUNT_JSON", "VERCEL_TOKEN", "GITHUB_TOKEN"} {
		if strings.Contains(joined, bad) {
			t.Fatalf("expected %s stripped, got: %v", bad, got)
		}
	}
}

func TestValidateModelIDRejectsFlags(t *testing.T) {
	if err := ValidateModelID("--dangerously-skip-permissions"); err == nil {
		t.Fatal("expected flag injection rejected")
	}
	if err := ValidateModelID("gpt-6.3-astra"); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if err := ValidateModelID("openai/gpt-4.1"); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestParseJSONOutputEnvelopes(t *testing.T) {
	raw := `{"type":"result","result":"` + "```json\\n{\\\"role_title\\\":\\\"BA\\\",\\\"company_name\\\":\\\"BCA\\\"}\\n```" + `"}`
	obj, ok := ParseJSONOutput(raw)
	if !ok {
		t.Fatal("expected valid unwrapped JSON")
	}
	if obj["role_title"] != "BA" {
		t.Fatalf("expected role_title BA, got %v", obj)
	}
	if !IsModelUnavailableText("Error: model not found: foo") {
		t.Fatal("expected model unavailable match")
	}
}

func TestBuildCodexAndAgyHardcodedSandbox(t *testing.T) {
	codexArgs := strings.Join(BuildCodexArgs("gpt-6.3-astra", "/tmp/s.json", "/tmp/o.json", true, []string{"/tmp/a.png"}), " ")
	if !strings.Contains(codexArgs, "-s read-only") || !strings.Contains(codexArgs, "--ephemeral") {
		t.Fatalf("missing codex sandbox flags: %s", codexArgs)
	}
	agyArgs := strings.Join(BuildAgyArgs("gemini-2.5-flash", "hello", "/tmp/s.json", []string{"/tmp/imgs"}), " ")
	if !strings.Contains(agyArgs, "--sandbox") || !strings.Contains(agyArgs, "--disable-slash-commands") {
		t.Fatalf("missing agy sandbox flags: %s", agyArgs)
	}
	if strings.Contains(agyArgs, "--resume") || strings.Contains(agyArgs, "--continue") {
		t.Fatalf("must not pass resume flags: %s", agyArgs)
	}
}
