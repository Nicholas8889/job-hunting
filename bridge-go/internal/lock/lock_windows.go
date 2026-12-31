//go:build windows

package lock

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type Lock struct {
	file *os.File
	path string
}

func Acquire(dataDir string) (*Lock, error) {
	lockPath := filepath.Join(dataDir, "bridge.lock")
	f, err := os.OpenFile(lockPath, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		if os.IsExist(err) {
			if raw, rerr := os.ReadFile(lockPath); rerr == nil {
				if pid, perr := strconv.Atoi(strings.TrimSpace(string(raw))); perr == nil && pid > 0 {
					return nil, fmt.Errorf("another jh-bridge instance may be running (pid %d; remove %s if stale)", pid, lockPath)
				}
			}
		}
		return nil, err
	}
	_, _ = fmt.Fprintf(f, "%d\n", os.Getpid())
	return &Lock{file: f, path: lockPath}, nil
}

func (l *Lock) Release() {
	if l == nil {
		return
	}
	if l.file != nil {
		_ = l.file.Close()
	}
	_ = os.Remove(l.path)
}
