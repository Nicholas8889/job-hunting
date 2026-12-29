package runner

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const (
	MaxPromptBytes = 512 * 1024
	MaxSchemaBytes = 256 * 1024
	MaxStdoutBytes = 10 * 1024 * 1024
	MaxStderrBytes = 2 * 1024 * 1024
	MaxImageBytes  = 10 * 1024 * 1024
)

var (
	blockedEnvRe  = regexp.MustCompile(`(?i)(smtp|mail|gmail|app_password|email_pass|imap|pop3|sendgrid|resend|^jobhunt_|^device_token$|^agent_token$|^firebase_|^google_application_credentials$|^vercel_|^ai_gateway_|^gh_token$|^github_token$|^aws_)`)
	modelIDRe     = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,95}$`)
	fenceRe       = regexp.MustCompile("(?s)```(?:json)?\\s*(.*?)\\s*```")
	errorLineRe   = regexp.MustCompile(`(?i)^\s*(ERROR:|error:|fatal:|invalid_json_schema)`)
	modelUnavailRe = regexp.MustCompile(`(?i)(model\s+not\s+found|unknown\s+model|invalid\s+model|unsupported\s+model|does\s+not\s+have\s+access|not\s+available|model_not_found)`)
)

type JobAsset struct {
	AssetID     string `json:"asset_id"`
	Kind        string `json:"kind"`
	Filename    string `json:"filename"`
	MimeType    string `json:"mime_type"`
	SHA256      string `json:"sha256"`
	SizeBytes   int64  `json:"size_bytes"`
	DownloadURL string `json:"download_url"`
}

type RunRequest struct {
	CLI        string
	Model      string
	Executable string
	Prompt     string
	SchemaJSON map[string]any
	WebSearch  bool
	Timeout    time.Duration
	Assets     []JobAsset
}

func BuildSanitizedEnv(base []string) []string {
	out := make([]string, 0, len(base))
	for _, entry := range base {
		idx := strings.IndexByte(entry, '=')
		if idx <= 0 {
			continue
		}
		key := entry[:idx]
		if blockedEnvRe.MatchString(key) {
			continue
		}
		out = append(out, entry)
	}
	return out
}

func ValidateModelID(model string) error {
	if !modelIDRe.MatchString(model) {
		return fmt.Errorf("invalid model identifier: %q", model)
	}
	return nil
}

func BuildCodexArgs(modelID, schemaFile, outputFile string, webSearch bool, imagePaths []string) []string {
	args := []string{
		"exec",
		"-m", modelID,
		"-s", "read-only",
		"-c", `approval_policy="never"`,
		"--ephemeral",
		"--skip-git-repo-check",
		"--output-schema", schemaFile,
		"-o", outputFile,
	}
	if webSearch {
		args = append(args, "--web-search", "live")
	}
	for _, img := range imagePaths {
		args = append(args, "-i", img)
	}
	args = append(args, "-")
	return args
}

func BuildAgyArgs(modelID, promptArg, schemaFile string, addDirs []string) []string {
	args := []string{
		"-p", promptArg,
		"--model", modelID,
		"--output-format", "json",
		"--json-schema", schemaFile,
		"--sandbox",
		"--disable-slash-commands",
	}
	for _, dir := range addDirs {
		args = append(args, "--add-dir", dir)
	}
	return args
}

func IsModelUnavailableText(text string) bool {
	return modelUnavailRe.MatchString(text)
}

func FormatCliErrorOutput(stderr, stdout string) string {
	combined := strings.TrimSpace(stderr + "\n" + stdout)
	var hits []string
	for _, line := range strings.Split(combined, "\n") {
		if errorLineRe.MatchString(line) {
			hits = append(hits, strings.TrimSpace(line))
		}
	}
	if len(hits) > 0 {
		if len(hits) > 4 {
			hits = hits[len(hits)-4:]
		}
		res := strings.Join(hits, " | ")
		if len(res) > 800 {
			return res[:800]
		}
		return res
	}
	if len(combined) > 800 {
		return combined[len(combined)-800:]
	}
	return combined
}

func unwrapEnvelope(val any, depth int) any {
	if depth > 4 {
		return val
	}
	m, ok := val.(map[string]any)
	if !ok {
		return val
	}
	if so, exists := m["structured_output"]; exists && so != nil {
		return unwrapEnvelope(so, depth+1)
	}
	// Avoid unwrapping real domain objects
	for _, domainKey := range []string{"role_title", "cv", "suggestions", "master_cv", "contacts"} {
		if _, exists := m[domainKey]; exists {
			return m
		}
	}
	_, hasType := m["type"]
	_, hasStatus := m["status"]
	_, hasUsage := m["usage"]
	_, hasSession := m["session_id"]
	isEnvelope := (hasType && m["type"] == "result") || hasStatus || hasUsage || hasSession || len(m) <= 3
	if !isEnvelope {
		return m
	}
	for _, key := range []string{"result", "response", "output", "text", "content", "message"} {
		raw, exists := m[key]
		if !exists || raw == nil {
			continue
		}
		if s, isStr := raw.(string); isStr {
			if parsed, ok := ParseJSONOutput(s); ok {
				return unwrapEnvelope(parsed, depth+1)
			}
			continue
		}
		if _, isObj := raw.(map[string]any); isObj {
			return unwrapEnvelope(raw, depth+1)
		}
	}
	return m
}

func ParseJSONOutput(raw string) (map[string]any, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return nil, false
	}
	tryObj := func(s string) (map[string]any, bool) {
		var v any
		if err := json.Unmarshal([]byte(s), &v); err != nil {
			return nil, false
		}
		unwrapped := unwrapEnvelope(v, 0)
		obj, ok := unwrapped.(map[string]any)
		return obj, ok
	}

	if obj, ok := tryObj(trimmed); ok {
		return obj, true
	}
	for _, match := range fenceRe.FindAllStringSubmatch(trimmed, -1) {
		if len(match) >= 2 {
			if obj, ok := tryObj(strings.TrimSpace(match[1])); ok {
				return obj, true
			}
		}
	}
	start := strings.IndexByte(trimmed, '{')
	end := strings.LastIndexByte(trimmed, '}')
	if start >= 0 && end > start {
		if obj, ok := tryObj(trimmed[start : end+1]); ok {
			return obj, true
		}
	}
	return nil, false
}

func isPrivateIP(ip net.IP) bool {
	return ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsUnspecified()
}

func safeAssetHTTPClient() *http.Client {
	dialer := &net.Dialer{Timeout: 10 * time.Second}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			host, port, err := net.SplitHostPort(addr)
			if err != nil {
				return nil, err
			}
			ips, err := net.DefaultResolver.LookupIPAddr(ctx, host)
			if err != nil {
				return nil, err
			}
			for _, ip := range ips {
				if isPrivateIP(ip.IP) {
					return nil, fmt.Errorf("blocked private/loopback IP for asset download: %s", ip.IP.String())
				}
			}
			return dialer.DialContext(ctx, network, net.JoinHostPort(ips[0].IP.String(), port))
		},
	}
	return &http.Client{
		Transport: transport,
		Timeout:   25 * time.Second,
		CheckRedirect: func(req *http.Request, via []*http.Request) error {
			if len(via) >= 3 {
				return fmt.Errorf("too many redirects")
			}
			if req.URL.Scheme != "https" {
				return fmt.Errorf("asset redirect must use https")
			}
			return nil
		},
	}
}

func sniffImageExt(buf []byte) string {
	if len(buf) >= 8 && string(buf[:8]) == "\x89PNG\r\n\x1a\n" {
		return ".png"
	}
	if len(buf) >= 3 && buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff {
		return ".jpg"
	}
	if len(buf) >= 12 && string(buf[:4]) == "RIFF" && string(buf[8:12]) == "WEBP" {
		return ".webp"
	}
	if len(buf) >= 6 && (string(buf[:6]) == "GIF87a" || string(buf[:6]) == "GIF89a") {
		return ".gif"
	}
	return ""
}

func downloadAssets(ctx context.Context, dir string, assets []JobAsset) ([]string, error) {
	if len(assets) == 0 {
		return nil, nil
	}
	imgDir := filepath.Join(dir, "images")
	if err := os.MkdirAll(imgDir, 0o700); err != nil {
		return nil, err
	}
	client := safeAssetHTTPClient()
	var paths []string
	var total int64
	for idx, a := range assets {
		if idx >= 10 {
			break
		}
		u, err := url.Parse(a.DownloadURL)
		if err != nil || u.Scheme != "https" {
			return nil, fmt.Errorf("asset URL must be HTTPS")
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, a.DownloadURL, nil)
		if err != nil {
			return nil, err
		}
		resp, err := client.Do(req)
		if err != nil {
			return nil, err
		}
		data, rerr := io.ReadAll(io.LimitReader(resp.Body, MaxImageBytes+1))
		_ = resp.Body.Close()
		if rerr != nil {
			return nil, rerr
		}
		if resp.StatusCode != http.StatusOK || int64(len(data)) > MaxImageBytes {
			return nil, fmt.Errorf("asset download failed (status %d, bytes %d)", resp.StatusCode, len(data))
		}
		total += int64(len(data))
		if total > 25*1024*1024 {
			return nil, fmt.Errorf("total asset size exceeds 25 MB limit")
		}
		sum := sha256.Sum256(data)
		if a.SHA256 != "" && hex.EncodeToString(sum[:]) != strings.ToLower(a.SHA256) {
			return nil, fmt.Errorf("asset SHA-256 mismatch for %s", a.AssetID)
		}
		ext := sniffImageExt(data)
		if ext == "" {
			return nil, fmt.Errorf("unsupported image signature for %s", a.AssetID)
		}
		safeFile := filepath.Join(imgDir, fmt.Sprintf("asset_%d%s", idx, ext))
		if err := os.WriteFile(safeFile, data, 0o600); err != nil {
			return nil, err
		}
		paths = append(paths, safeFile)
	}
	return paths, nil
}

type limitedBuffer struct {
	buf bytes.Buffer
	max int
}

func (l *limitedBuffer) Write(p []byte) (int, error) {
	rem := l.max - l.buf.Len()
	if rem > 0 {
		if len(p) > rem {
			l.buf.Write(p[:rem])
		} else {
			l.buf.Write(p)
		}
	}
	return len(p), nil
}

func Execute(ctx context.Context, req RunRequest) (result map[string]any, errCode string, err error) {
	if req.CLI != "codex" && req.CLI != "agy" {
		return nil, "generic", fmt.Errorf("unsupported CLI: %q", req.CLI)
	}
	if err := ValidateModelID(req.Model); err != nil {
		return nil, "model_unavailable", err
	}
	if len(req.Prompt) > MaxPromptBytes {
		return nil, "generic", fmt.Errorf("prompt exceeds %d bytes", MaxPromptBytes)
	}
	schemaBytes, err := json.Marshal(req.SchemaJSON)
	if err != nil || len(schemaBytes) > MaxSchemaBytes {
		return nil, "generic", fmt.Errorf("invalid or oversized schema_json")
	}

	tempDir, err := os.MkdirTemp("", "jobhunt-ai-*")
	if err != nil {
		return nil, "generic", err
	}
	defer os.RemoveAll(tempDir)

	schemaFile := filepath.Join(tempDir, "schema.json")
	if err := os.WriteFile(schemaFile, schemaBytes, 0o600); err != nil {
		return nil, "generic", err
	}
	outputFile := filepath.Join(tempDir, "output.json")

	imgPaths, err := downloadAssets(ctx, tempDir, req.Assets)
	if err != nil {
		return nil, "generic", err
	}

	timeout := req.Timeout
	if timeout <= 0 || timeout > 5*time.Minute {
		timeout = 3 * time.Minute
	}
	runCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	var cmd *exec.Cmd
	if req.CLI == "codex" {
		args := BuildCodexArgs(req.Model, schemaFile, outputFile, req.WebSearch, imgPaths)
		cmd = exec.CommandContext(runCtx, req.Executable, args...)
		cmd.Stdin = strings.NewReader(req.Prompt)
	} else {
		var addDirs []string
		seenDir := map[string]bool{}
		promptArg := req.Prompt
		if len(promptArg) > 22000 {
			promptFile := filepath.Join(tempDir, "prompt.txt")
			if err := os.WriteFile(promptFile, []byte(promptArg), 0o600); err != nil {
				return nil, "generic", err
			}
			promptArg = fmt.Sprintf("Read the complete task instructions and data in %s and return ONLY valid JSON matching the provided JSON schema.", promptFile)
			seenDir[tempDir] = true
			addDirs = append(addDirs, tempDir)
		}
		for _, p := range imgPaths {
			d := filepath.Dir(p)
			if !seenDir[d] {
				seenDir[d] = true
				addDirs = append(addDirs, d)
			}
		}
		args := BuildAgyArgs(req.Model, promptArg, schemaFile, addDirs)
		cmd = exec.CommandContext(runCtx, req.Executable, args...)
	}

	cmd.Env = BuildSanitizedEnv(os.Environ())
	prepareCommand(cmd)
	var stdout, stderr limitedBuffer
	stdout.max = MaxStdoutBytes
	stderr.max = MaxStderrBytes
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr

	runErr := cmd.Run()
	if runCtx.Err() == context.DeadlineExceeded {
		return nil, "generic", fmt.Errorf("AI CLI timed out after %s", timeout)
	}
	if runErr != nil {
		combined := stderr.buf.String() + "\n" + stdout.buf.String()
		if IsModelUnavailableText(combined) {
			return nil, "model_unavailable", fmt.Errorf("model unavailable: %s", FormatCliErrorOutput(stderr.buf.String(), stdout.buf.String()))
		}
		return nil, "generic", fmt.Errorf("CLI failed: %s", FormatCliErrorOutput(stderr.buf.String(), stdout.buf.String()))
	}

	rawOut := stdout.buf.String()
	if req.CLI == "codex" {
		if fileBytes, ferr := os.ReadFile(outputFile); ferr == nil && len(strings.TrimSpace(string(fileBytes))) > 0 {
			rawOut = string(fileBytes)
		}
	}
	parsed, ok := ParseJSONOutput(rawOut)
	if !ok {
		return nil, "generic", fmt.Errorf("CLI returned invalid JSON output")
	}
	return parsed, "", nil
}

func SweepStaleTempDirs() {
	entries, err := os.ReadDir(os.TempDir())
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-1 * time.Hour)
	for _, e := range entries {
		if !e.IsDir() || !strings.HasPrefix(e.Name(), "jobhunt-ai-") {
			continue
		}
		full := filepath.Join(os.TempDir(), e.Name())
		if info, ierr := e.Info(); ierr == nil && info.ModTime().Before(cutoff) {
			_ = os.RemoveAll(full)
		}
	}
}
