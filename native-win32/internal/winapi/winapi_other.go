//go:build !windows

package winapi

type ProcInfo struct {
	PID     uint32 `json:"pid"`
	PPID    uint32 `json:"ppid"`
	ExeName string `json:"exeName"`
	ExePath string `json:"exePath,omitempty"`
}

type WindowInfo struct {
	HWND    uint64 `json:"hwnd"`
	PID     uint32 `json:"pid"`
	ExeName string `json:"exeName"`
	ExePath string `json:"exePath,omitempty"`
	Title   string `json:"title"`
}

func SnapshotProcesses() map[uint32]ProcInfo { return map[uint32]ProcInfo{} }
func AncestorChain(startPID uint32, procs map[uint32]ProcInfo, maxDepth int) []ProcInfo {
	return nil
}
func ListVisibleWindows(procs map[uint32]ProcInfo) []WindowInfo { return nil }
func FindBestHostWindow(source string, targetHWND uint64, targetPID uint32, workspace string, ancestors []ProcInfo) *WindowInfo {
	return nil
}
func FocusWindow(hwndUint uint64) bool { return false }
func SendQuickSearch(source string, query string, pressEnter bool) {}
