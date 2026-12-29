package keyring

import (
	"bytes"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/Nicholas8889/job-hunting/bridge-go/internal/config"
)

const (
	serviceName = "job-hunting-bridge"
	accountName = "device-token"
)

func fallbackAllowed() bool {
	return os.Getenv("JH_KEYRING_FILE_FALLBACK") == "1"
}

func fallbackPath() (string, error) {
	dir, err := config.DataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "device_token.secret"), nil
}

func SetToken(token string) error {
	var err error
	switch runtime.GOOS {
	case "darwin":
		cmd := exec.Command("security", "add-generic-password", "-U", "-s", serviceName, "-a", accountName, "-w", token)
		err = cmd.Run()
	case "linux":
		if _, lookErr := exec.LookPath("secret-tool"); lookErr == nil {
			cmd := exec.Command("secret-tool", "store", "--label=Job Hunting Bridge", "service", serviceName, "account", accountName)
			cmd.Stdin = strings.NewReader(token)
			err = cmd.Run()
		} else {
			err = fmt.Errorf("secret-tool not installed")
		}
	default:
		err = fmt.Errorf("OS keyring helper unavailable on %s", runtime.GOOS)
	}

	if err == nil {
		return nil
	}
	if !fallbackAllowed() {
		return fmt.Errorf("failed to store token in OS keyring (%w). Refusing plaintext fallback unless JH_KEYRING_FILE_FALLBACK=1 is set explicitly", err)
	}
	path, perr := fallbackPath()
	if perr != nil {
		return perr
	}
	if derr := os.MkdirAll(filepath.Dir(path), 0o700); derr != nil {
		return derr
	}
	fmt.Fprintln(os.Stderr, "[warn] Storing device token in 0600 fallback file because JH_KEYRING_FILE_FALLBACK=1 is set.")
	return os.WriteFile(path, []byte(strings.TrimSpace(token)), 0o600)
}

func GetToken() (string, error) {
	switch runtime.GOOS {
	case "darwin":
		cmd := exec.Command("security", "find-generic-password", "-s", serviceName, "-a", accountName, "-w")
		out, err := cmd.Output()
		if err == nil {
			return strings.TrimSpace(string(out)), nil
		}
	case "linux":
		if _, lookErr := exec.LookPath("secret-tool"); lookErr == nil {
			cmd := exec.Command("secret-tool", "lookup", "service", serviceName, "account", accountName)
			var out bytes.Buffer
			cmd.Stdout = &out
			if err := cmd.Run(); err == nil {
				return strings.TrimSpace(out.String()), nil
			}
		}
	}

	path, err := fallbackPath()
	if err != nil {
		return "", err
	}
	raw, err := os.ReadFile(path)
	if err == nil {
		return strings.TrimSpace(string(raw)), nil
	}
	return "", fmt.Errorf("device token not found; run 'jh-bridge pair' first")
}

func DeleteToken() {
	switch runtime.GOOS {
	case "darwin":
		_ = exec.Command("security", "delete-generic-password", "-s", serviceName, "-a", accountName).Run()
	case "linux":
		if _, lookErr := exec.LookPath("secret-tool"); lookErr == nil {
			_ = exec.Command("secret-tool", "clear", "service", serviceName, "account", accountName).Run()
		}
	}
	if path, err := fallbackPath(); err == nil {
		_ = os.Remove(path)
	}
}
