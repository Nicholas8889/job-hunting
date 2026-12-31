package discovery

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strings"
	"time"
)

type ModelInfo struct {
	ID        string `json:"id"`
	Label     string `json:"label"`
	IsDefault bool   `json:"is_default"`
}

type CliCapability struct {
	ID        string      `json:"id"`
	Installed bool        `json:"installed"`
	Version   string      `json:"version,omitempty"`
	Models    []ModelInfo `json:"models"`
	Error     string      `json:"error,omitempty"`
}

type Capabilities struct {
	CLIs            []CliCapability `json:"clis"`
	ChromeAvailable bool            `json:"chrome_available"`
}

var defaultCodexModels = []ModelInfo{
	{ID: "gpt-6.3-astra", Label: "GPT-6.3 Astra", IsDefault: true},
	{ID: "gpt-5.4", Label: "GPT-5.4"},
	{ID: "gpt-5.3-codex", Label: "GPT-5.3 Codex"},
	{ID: "o3", Label: "o3"},
	{ID: "o4-mini", Label: "o4-mini"},
}

var modelIDRe = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,95}$`)
var fetchingRe = regexp.MustCompile(`(?i)^fetching\s+`)

func HashCapabilities(caps Capabilities) string {
	b, _ := json.Marshal(caps)
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

func augmentedPathDirs(capturedPATH string) []string {
	var dirs []string
	seen := map[string]bool{}
	add := func(d string) {
		d = strings.TrimSpace(d)
		if d == "" || seen[d] {
			return
		}
		seen[d] = true
		dirs = append(dirs, d)
	}
	for _, p := range filepath.SplitList(os.Getenv("PATH")) {
		add(p)
	}
	for _, p := range filepath.SplitList(capturedPATH) {
		add(p)
	}
	home, _ := os.UserHomeDir()
	if runtime.GOOS == "windows" {
		local := os.Getenv("LOCALAPPDATA")
		appdata := os.Getenv("APPDATA")
		if local != "" {
			add(filepath.Join(local, "Programs", "OpenAI", "Codex", "bin"))
			add(filepath.Join(local, "agy", "bin"))
		}
		if appdata != "" {
			add(filepath.Join(appdata, "npm"))
		}
	} else {
		add("/opt/homebrew/bin")
		add("/usr/local/bin")
		if home != "" {
			add(filepath.Join(home, ".local", "bin"))
			add(filepath.Join(home, ".npm-global", "bin"))
			add(filepath.Join(home, ".volta", "bin"))
			add(filepath.Join(home, ".bun", "bin"))
			add(filepath.Join(home, ".cargo", "bin"))
			if matches, _ := filepath.Glob(filepath.Join(home, ".nvm", "versions", "node", "*", "bin")); len(matches) > 0 {
				sort.Sort(sort.Reverse(sort.StringSlice(matches)))
				for _, m := range matches {
					add(m)
				}
			}
		}
	}
	return dirs
}

func FindExecutable(name string, capturedPATH string) string {
	if p, err := exec.LookPath(name); err == nil {
		return p
	}
	names := []string{name}
	if runtime.GOOS == "windows" {
		names = []string{name + ".exe", name + ".cmd", name}
	}
	for _, dir := range augmentedPathDirs(capturedPATH) {
		for _, candidate := range names {
			full := filepath.Join(dir, candidate)
			if st, err := os.Stat(full); err == nil && !st.IsDir() {
				return full
			}
		}
	}
	return ""
}

func FindChrome(capturedPATH string) bool {
	if runtime.GOOS == "windows" {
		candidates := []string{
			filepath.Join(os.Getenv("ProgramFiles"), "Google", "Chrome", "Application", "chrome.exe"),
			filepath.Join(os.Getenv("ProgramFiles(x86)"), "Google", "Chrome", "Application", "chrome.exe"),
			filepath.Join(os.Getenv("ProgramFiles(x86)"), "Microsoft", "Edge", "Application", "msedge.exe"),
			filepath.Join(os.Getenv("ProgramFiles"), "Microsoft", "Edge", "Application", "msedge.exe"),
		}
		for _, c := range candidates {
			if c != "" {
				if _, err := os.Stat(c); err == nil {
					return true
				}
			}
		}
		return false
	}
	if runtime.GOOS == "darwin" {
		for _, c := range []string{
			"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
			"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
		} {
			if _, err := os.Stat(c); err == nil {
				return true
			}
		}
		return false
	}
	for _, name := range []string{"google-chrome", "chromium", "chromium-browser"} {
		if FindExecutable(name, capturedPATH) != "" {
			return true
		}
	}
	return false
}

func runQuickVersion(exe string, args ...string) string {
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, exe, args...)
	out, err := cmd.Output()
	if err != nil {
		return ""
	}
	line := strings.TrimSpace(strings.Split(string(out), "\n")[0])
	return line
}

func loadCodexModels() []ModelInfo {
	codexHome := os.Getenv("CODEX_HOME")
	if codexHome == "" {
		home, _ := os.UserHomeDir()
		codexHome = filepath.Join(home, ".codex")
	}
	raw, err := os.ReadFile(filepath.Join(codexHome, "models_cache.json"))
	if err != nil {
		return defaultCodexModels
	}
	var payload struct {
		Models []struct {
			Slug        string `json:"slug"`
			DisplayName string `json:"display_name"`
		} `json:"models"`
	}
	if err := json.Unmarshal(raw, &payload); err != nil || len(payload.Models) == 0 {
		return defaultCodexModels
	}
	var out []ModelInfo
	for _, m := range payload.Models {
		slug := strings.TrimSpace(m.Slug)
		if slug == "" || slug == "codex-auto-review" || !modelIDRe.MatchString(slug) {
			continue
		}
		label := strings.TrimSpace(m.DisplayName)
		if label == "" {
			label = slug
		}
		out = append(out, ModelInfo{ID: slug, Label: label, IsDefault: len(out) == 0})
	}
	if len(out) == 0 {
		return defaultCodexModels
	}
	return out
}

func ParseAgyModelsOutput(raw string) []ModelInfo {
	var out []ModelInfo
	seen := map[string]bool{}
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || fetchingRe.MatchString(line) {
			continue
		}
		var id, label string
		if strings.Contains(line, "\t") {
			parts := strings.SplitN(line, "\t", 2)
			id = strings.TrimSpace(parts[0])
			label = strings.TrimSpace(parts[1])
		} else {
			fields := regexp.MustCompile(`\s{2,}`).Split(line, 2)
			id = strings.TrimSpace(fields[0])
			if len(fields) > 1 {
				label = strings.TrimSpace(fields[1])
			}
		}
		if id == "" || seen[id] || !modelIDRe.MatchString(id) {
			continue
		}
		seen[id] = true
		if label == "" {
			label = id
		}
		out = append(out, ModelInfo{ID: id, Label: label, IsDefault: len(out) == 0})
	}
	return out
}

func Discover(capturedPATH string) Capabilities {
	caps := Capabilities{
		CLIs:            make([]CliCapability, 0, 2),
		ChromeAvailable: FindChrome(capturedPATH),
	}

	if codexExe := FindExecutable("codex", capturedPATH); codexExe != "" {
		caps.CLIs = append(caps.CLIs, CliCapability{
			ID:        "codex",
			Installed: true,
			Version:   runQuickVersion(codexExe, "exec", "--version"),
			Models:    loadCodexModels(),
		})
	} else {
		caps.CLIs = append(caps.CLIs, CliCapability{ID: "codex", Installed: false, Models: []ModelInfo{}})
	}

	if agyExe := FindExecutable("agy", capturedPATH); agyExe != "" {
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		cmd := exec.CommandContext(ctx, agyExe, "models")
		rawOut, err := cmd.Output()
		cancel()
		models := []ModelInfo{}
		errMsg := ""
		if err == nil {
			models = ParseAgyModelsOutput(string(rawOut))
		} else {
			errMsg = err.Error()
		}
		caps.CLIs = append(caps.CLIs, CliCapability{
			ID:        "agy",
			Installed: true,
			Version:   runQuickVersion(agyExe, "--version"),
			Models:    models,
			Error:     errMsg,
		})
	} else {
		caps.CLIs = append(caps.CLIs, CliCapability{ID: "agy", Installed: false, Models: []ModelInfo{}})
	}

	return caps
}
