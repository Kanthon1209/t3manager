// Native helper shared by the Start menu shortcut and interactive MSI installs.
// The installer owns no credentials. Enrollment runs in a separate user console.
package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"unsafe"
)

func main() {
	self, err := os.Executable()
	if err == nil {
		dir := filepath.Dir(self)
		// The launcher is x86 on both x64 and ARM64. Start native PowerShell
		// so the bootstrap selects the host's runtime and scheduled tasks.
		shell := filepath.Join(os.Getenv("SystemRoot"), "Sysnative", "WindowsPowerShell", "v1.0", "powershell.exe")
		if len(os.Args) == 2 && os.Args[1] == "--install-components" {
			// MSI waits for this per-user action. No prompts, network or enrollment.
			cmd := exec.Command(shell, "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "RemoteSigned", "-File", filepath.Join(dir, "connect.ps1"), "-ComponentsOnly")
			cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
			if cmd.Run() != nil {
				os.Exit(1)
			}
			return
		}
		// Avoid inherited/null standard handles. Node must see a real TTY.
		app, _ := syscall.UTF16PtrFromString(shell)
		line, _ := syscall.UTF16PtrFromString(syscall.EscapeArg(shell) + " -NoLogo -NoProfile -ExecutionPolicy RemoteSigned -File " + syscall.EscapeArg(filepath.Join(dir, "connect.ps1")))
		var startup syscall.StartupInfo
		startup.Cb = uint32(unsafe.Sizeof(startup))
		var child syscall.ProcessInformation
		const createNewConsole = 0x10
		err = syscall.CreateProcess(app, line, nil, nil, false, createNewConsole, nil, nil, &startup, &child)
		if err == nil {
			syscall.CloseHandle(child.Thread)
			syscall.CloseHandle(child.Process)
		}
	}
	if err != nil {
		message, _ := syscall.UTF16PtrFromString("无法启动 Windows PowerShell。请在 Windows x64 或 ARM64 上重试。")
		title, _ := syscall.UTF16PtrFromString("T3 Manager Setup")
		box := syscall.NewLazyDLL("user32.dll").NewProc("MessageBoxW")
		box.Call(0, uintptr(unsafe.Pointer(message)), uintptr(unsafe.Pointer(title)), 0x10)
		os.Exit(1)
	}
}
