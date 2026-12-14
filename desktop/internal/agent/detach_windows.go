package agent

import (
	"os/exec"
	"syscall"
)

func detach(cmd *exec.Cmd) {
	const createNewProcessGroup = 0x200
	cmd.SysProcAttr = &syscall.SysProcAttr{CreationFlags: createNewProcessGroup, HideWindow: true}
}
