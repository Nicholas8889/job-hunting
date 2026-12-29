package logutil

import (
	"fmt"
	"os"
	"path/filepath"
	"sync"
)

const (
	MaxLogBytes = 5 * 1024 * 1024
	MaxBackups  = 3
)

type RotatingWriter struct {
	mu   sync.Mutex
	path string
}

func NewRotatingWriter(path string) *RotatingWriter {
	return &RotatingWriter{path: path}
}

func (w *RotatingWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(w.path), 0o700); err != nil {
		return 0, err
	}
	if st, err := os.Stat(w.path); err == nil && st.Size()+int64(len(p)) > MaxLogBytes {
		w.rotate()
	}
	f, err := os.OpenFile(w.path, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
	if err != nil {
		return 0, err
	}
	defer f.Close()
	return f.Write(p)
}

func (w *RotatingWriter) rotate() {
	_ = os.Remove(fmt.Sprintf("%s.%d", w.path, MaxBackups))
	for i := MaxBackups - 1; i >= 1; i-- {
		src := fmt.Sprintf("%s.%d", w.path, i)
		dst := fmt.Sprintf("%s.%d", w.path, i+1)
		_ = os.Rename(src, dst)
	}
	_ = os.Rename(w.path, fmt.Sprintf("%s.1", w.path))
}
