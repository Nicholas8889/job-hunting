//go:build !windows

package runner

import (
	"os/exec"
	"syscall"
	"time"
)

func prepareCommand(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process == nil {
			return nil
		}
		pgid := -cmd.Process.Pid
		if err := syscall.Kill(pgid, syscall.SIGTERM); err != nil {
			return cmd.Process.Kill()
		}
		go func(id int) {
			time.Sleep(2 * time.Second)
			_ = syscall.Kill(id, syscall.SIGKILL)
		}(pgid)
		return nil
	}
	cmd.WaitDelay = 3 * time.Second
}
