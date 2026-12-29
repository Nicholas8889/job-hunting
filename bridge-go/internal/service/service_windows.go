//go:build windows

package service

import (
	"fmt"
	"os/exec"
	"syscall"
)

const runKey = `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
const valueName = "JobHuntingBridge"

func Install(exePath string) (string, error) {
	cmd := exec.Command("reg", "add", runKey, "/v", valueName, "/t", "REG_SZ", "/d", fmt.Sprintf(`"%s" run`, exePath), "/f")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	if out, err := cmd.CombinedOutput(); err != nil {
		return "", fmt.Errorf("failed to register startup key: %v (%s)", err, string(out))
	}
	return runKey + "\\" + valueName, nil
}

func Uninstall() error {
	cmd := exec.Command("reg", "delete", runKey, "/v", valueName, "/f")
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x08000000}
	_ = cmd.Run()
	return nil
}
