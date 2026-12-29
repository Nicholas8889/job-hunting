//go:build !windows

package service

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

const launchAgentLabel = "com.jobhunting.bridge"
const systemdUnitName = "jobhunting-bridge.service"

func Install(exePath string) (string, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return "", err
	}
	if runtime.GOOS == "darwin" {
		dir := filepath.Join(home, "Library", "LaunchAgents")
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return "", err
		}
		plistPath := filepath.Join(dir, launchAgentLabel+".plist")
		plist := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>%s</string>
  <key>ProgramArguments</key>
  <array><string>%s</string><string>run</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>15</integer>
</dict>
</plist>
`, launchAgentLabel, xmlEscape(exePath))
		if err := os.WriteFile(plistPath, []byte(plist), 0o600); err != nil {
			return "", err
		}
		return plistPath, nil
	}

	// Linux: systemd --user unit (zero sudo)
	unitDir := filepath.Join(home, ".config", "systemd", "user")
	if err := os.MkdirAll(unitDir, 0o755); err != nil {
		return "", err
	}
	unitPath := filepath.Join(unitDir, systemdUnitName)
	unit := fmt.Sprintf(`[Unit]
Description=Job Hunting Local CLI Companion Bridge
After=network-online.target

[Service]
ExecStart="%s" run
Restart=on-failure
RestartSec=15

[Install]
WantedBy=default.target
`, exePath)
	if err := os.WriteFile(unitPath, []byte(unit), 0o600); err != nil {
		return "", err
	}
	_ = exec.Command("systemctl", "--user", "daemon-reload").Run()
	return unitPath, nil
}

func Uninstall() error {
	home, err := os.UserHomeDir()
	if err != nil {
		return err
	}
	if runtime.GOOS == "darwin" {
		plistPath := filepath.Join(home, "Library", "LaunchAgents", launchAgentLabel+".plist")
		_ = exec.Command("launchctl", "unload", plistPath).Run()
		_ = os.Remove(plistPath)
		return nil
	}
	unitPath := filepath.Join(home, ".config", "systemd", "user", systemdUnitName)
	_ = exec.Command("systemctl", "--user", "disable", "--now", systemdUnitName).Run()
	_ = os.Remove(unitPath)
	_ = exec.Command("systemctl", "--user", "daemon-reload").Run()
	return nil
}

func xmlEscape(s string) string {
	r := strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", "\"", "&quot;")
	return r.Replace(s)
}
