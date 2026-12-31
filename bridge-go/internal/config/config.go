package config

import (
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
)

const AppDirName = "JobHuntingBridge"

type Config struct {
	ServerURL            string   `json:"server_url"`
	AllowedServerOrigins []string `json:"allowed_server_origins,omitempty"`
	DeviceID             string   `json:"device_id,omitempty"`
	DeviceName           string   `json:"device_name,omitempty"`
	CapturedPATH         string   `json:"captured_path,omitempty"`
}

func DataDir() (string, error) {
	if override := strings.TrimSpace(os.Getenv("JH_BRIDGE_DIR")); override != "" {
		return override, nil
	}
	switch runtime.GOOS {
	case "windows":
		base := os.Getenv("LOCALAPPDATA")
		if base == "" {
			home, err := os.UserHomeDir()
			if err != nil {
				return "", err
			}
			base = filepath.Join(home, "AppData", "Local")
		}
		return filepath.Join(base, AppDirName), nil
	case "darwin":
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, "Library", "Application Support", AppDirName), nil
	default:
		if xdg := os.Getenv("XDG_DATA_HOME"); xdg != "" {
			return filepath.Join(xdg, "jobhunting-bridge"), nil
		}
		home, err := os.UserHomeDir()
		if err != nil {
			return "", err
		}
		return filepath.Join(home, ".local", "share", "jobhunting-bridge"), nil
	}
}

func EnsureDirs() (dataDir, logPath string, err error) {
	dataDir, err = DataDir()
	if err != nil {
		return "", "", err
	}
	if err := os.MkdirAll(filepath.Join(dataDir, "logs"), 0o700); err != nil {
		return "", "", err
	}
	return dataDir, filepath.Join(dataDir, "logs", "bridge.log"), nil
}

func ConfigPath() (string, error) {
	dir, err := DataDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(dir, "config.json"), nil
}

func Load() (*Config, error) {
	path, err := ConfigPath()
	if err != nil {
		return nil, err
	}
	raw, err := os.ReadFile(path)
	if os.IsNotExist(err) {
		hostname, _ := os.Hostname()
		return &Config{DeviceName: hostname}, nil
	}
	if err != nil {
		return nil, err
	}
	var cfg Config
	if err := json.Unmarshal(raw, &cfg); err != nil {
		return nil, fmt.Errorf("invalid config.json: %w", err)
	}
	return &cfg, nil
}

func Save(cfg *Config) error {
	dir, _, err := EnsureDirs()
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	tmp := filepath.Join(dir, "config.json.tmp")
	target := filepath.Join(dir, "config.json")
	if err := os.WriteFile(tmp, data, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, target)
}

func ValidateServerURL(raw string, allowHTTP bool) (string, error) {
	trimmed := strings.TrimRight(strings.TrimSpace(raw), "/")
	u, err := url.Parse(trimmed)
	if err != nil || u.Host == "" {
		return "", fmt.Errorf("invalid server URL: %s", raw)
	}
	if u.Scheme == "https" {
		return trimmed, nil
	}
	if u.Scheme == "http" && allowHTTP {
		host := u.Hostname()
		if host == "127.0.0.1" || host == "localhost" || host == "::1" {
			return trimmed, nil
		}
	}
	return "", fmt.Errorf("server URL must use HTTPS (HTTP allowed only for localhost): %s", raw)
}
