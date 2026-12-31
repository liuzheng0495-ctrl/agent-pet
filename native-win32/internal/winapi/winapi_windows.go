//go:build windows

package winapi

import (
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unicode/utf16"
	"unsafe"
)

var (
	user32                       = syscall.NewLazyDLL("user32.dll")
	kernel32                     = syscall.NewLazyDLL("kernel32.dll")
	procEnumWindows              = user32.NewProc("EnumWindows")
	procIsWindow                 = user32.NewProc("IsWindow")
	procIsWindowVisible          = user32.NewProc("IsWindowVisible")
	procIsIconic                 = user32.NewProc("IsIconic")
	procGetWindowTextLengthW     = user32.NewProc("GetWindowTextLengthW")
	procGetWindowTextW           = user32.NewProc("GetWindowTextW")
	procGetWindowThreadProcessId = user32.NewProc("GetWindowThreadProcessId")
	procGetWindowLongPtrW        = user32.NewProc("GetWindowLongPtrW")
	procGetForegroundWindow      = user32.NewProc("GetForegroundWindow")
	procSetForegroundWindow      = user32.NewProc("SetForegroundWindow")
	procBringWindowToTop         = user32.NewProc("BringWindowToTop")
	procShowWindow               = user32.NewProc("ShowWindow")
	procAllowSetForegroundWindow = user32.NewProc("AllowSetForegroundWindow")
	procAttachThreadInput        = user32.NewProc("AttachThreadInput")
	procSendInput                = user32.NewProc("SendInput")
	procQueryFullProcessImageW   = kernel32.NewProc("QueryFullProcessImageNameW")
	procGetCurrentThreadId       = kernel32.NewProc("GetCurrentThreadId")
)

const (
	swShow                  = 5
	swRestore               = 9
	gwlExStyle              = ^uintptr(19) // -20
	wsExToolWindow          = 0x00000080
	processQueryLimitedInfo = 0x1000
	asfwAny                 = ^uint32(0)

	inputKeyboard     = 1
	keyeventfKeyUp    = 0x0002
	keyeventfUnicode  = 0x0004
	vkBack            = 0x08
	vkReturn          = 0x0D
	vkControl         = 0x11
	vkMenu            = 0x12 // Alt
	vkA               = 0x41
	vkK               = 0x4B
	vkF               = 0x46
)

// Ensure exact 40-byte Win64 INPUT struct alignment at compile time.
type keyboardInput struct {
	wVk         uint16
	wScan       uint16
	dwFlags     uint32
	time        uint32
	_pad0       uint32
	dwExtraInfo uintptr
	_unionPad   [8]byte
}

type inputRecord struct {
	inputType uint32
	_pad      uint32
	ki        keyboardInput
}

var _ [40]byte = [unsafe.Sizeof(inputRecord{})]byte{}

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

func SnapshotProcesses() map[uint32]ProcInfo {
	out := make(map[uint32]ProcInfo)
	snap, err := syscall.CreateToolhelp32Snapshot(syscall.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return out
	}
	defer syscall.CloseHandle(snap)

	var pe syscall.ProcessEntry32
	pe.Size = uint32(unsafe.Sizeof(pe))
	if err := syscall.Process32First(snap, &pe); err != nil {
		return out
	}
	for {
		exe := syscall.UTF16ToString(pe.ExeFile[:])
		out[pe.ProcessID] = ProcInfo{
			PID:     pe.ProcessID,
			PPID:    pe.ParentProcessID,
			ExeName: exe,
			ExePath: queryProcessPath(pe.ProcessID),
		}
		if err := syscall.Process32Next(snap, &pe); err != nil {
			break
		}
	}
	return out
}

func queryProcessPath(pid uint32) string {
	if pid == 0 {
		return ""
	}
	h, err := syscall.OpenProcess(processQueryLimitedInfo, false, pid)
	if err != nil {
		return ""
	}
	defer syscall.CloseHandle(h)

	buf := make([]uint16, 1024)
	size := uint32(len(buf))
	r1, _, _ := procQueryFullProcessImageW.Call(
		uintptr(h),
		0,
		uintptr(unsafe.Pointer(&buf[0])),
		uintptr(unsafe.Pointer(&size)),
	)
	if r1 == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:size])
}

func AncestorChain(startPID uint32, procs map[uint32]ProcInfo, maxDepth int) []ProcInfo {
	var chain []ProcInfo
	visited := make(map[uint32]bool)
	cur := startPID
	for i := 0; i < maxDepth && cur != 0 && !visited[cur]; i++ {
		visited[cur] = true
		info, ok := procs[cur]
		if !ok {
			break
		}
		chain = append(chain, info)
		cur = info.PPID
	}
	return chain
}

func ListVisibleWindows(procs map[uint32]ProcInfo) []WindowInfo {
	if procs == nil {
		procs = SnapshotProcesses()
	}
	var windows []WindowInfo
	cb := syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return 1
		}
		exStyle, _, _ := procGetWindowLongPtrW.Call(hwnd, gwlExStyle)
		if (exStyle & wsExToolWindow) != 0 {
			return 1
		}
		title := getWindowTitle(hwnd)
		if strings.TrimSpace(title) == "" {
			return 1
		}
		var pid uint32
		procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&pid)))
		pinfo := procs[pid]
		windows = append(windows, WindowInfo{
			HWND:    uint64(hwnd),
			PID:     pid,
			ExeName: pinfo.ExeName,
			ExePath: pinfo.ExePath,
			Title:   title,
		})
		return 1
	})
	procEnumWindows.Call(cb, 0)
	return windows
}

func getWindowTitle(hwnd uintptr) string {
	length, _, _ := procGetWindowTextLengthW.Call(hwnd)
	if length == 0 {
		return ""
	}
	buf := make([]uint16, length+1)
	procGetWindowTextW.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), length+1)
	return syscall.UTF16ToString(buf)
}

func isSelfPetWindow(w WindowInfo) bool {
	exeLower := strings.ToLower(w.ExeName)
	titleLower := strings.ToLower(w.Title)
	if strings.Contains(exeLower, "agentpet") || strings.Contains(exeLower, "agent-pet") || strings.Contains(exeLower, "pet-win32") || strings.Contains(exeLower, "pet-hook") {
		return true
	}
	if strings.Contains(titleLower, "agentpet") {
		return true
	}
	return false
}

func FindBestHostWindow(source string, targetHWND uint64, targetPID uint32, workspace string, ancestors []ProcInfo) *WindowInfo {
	procs := SnapshotProcesses()
	windows := ListVisibleWindows(procs)
	wsBase := ""
	if workspace != "" {
		wsBase = strings.ToLower(filepath.Base(strings.TrimRight(workspace, `\/`)))
	}

	// 1. Direct HWND check if still valid and visible
	if targetHWND != 0 {
		for i := range windows {
			if windows[i].HWND == targetHWND && !isSelfPetWindow(windows[i]) {
				return &windows[i]
			}
		}
	}

	ancestorSet := make(map[uint32]int)
	for idx, a := range ancestors {
		ancestorSet[a.PID] = idx + 1
	}
	if targetPID != 0 {
		for idx, a := range AncestorChain(targetPID, procs, 12) {
			if _, exists := ancestorSet[a.PID]; !exists {
				ancestorSet[a.PID] = idx + 1
			}
		}
	}

	srcLower := strings.ToLower(source)
	var best *WindowInfo
	bestScore := 0

	for i := range windows {
		w := &windows[i]
		if isSelfPetWindow(*w) {
			continue
		}
		score := 0
		exeL := strings.ToLower(w.ExeName)
		pathL := strings.ToLower(w.ExePath)
		titleL := strings.ToLower(w.Title)

		if depth, ok := ancestorSet[w.PID]; ok {
			score += 120 - depth*5
		}

		switch srcLower {
		case "antigravity":
			if strings.Contains(exeL, "antigravity") || strings.Contains(pathL, "antigravity") {
				score += 100
			} else if strings.Contains(titleL, "antigravity") {
				score += 75
			}
		case "codex":
			if exeL == "codex.exe" || strings.Contains(pathL, "openai.codex") || strings.Contains(pathL, "\\codex\\") {
				score += 100
			} else if strings.Contains(exeL, "codex") {
				score += 85
			} else if strings.Contains(titleL, "codex") {
				score += 70
			}
		}

		// Secondary fallback for terminals / IDEs only if ancestor matched
		if score > 0 && wsBase != "" && len(wsBase) >= 2 && strings.Contains(titleL, wsBase) {
			score += 55
		}

		if score > bestScore {
			bestScore = score
			best = w
		}
	}

	return best
}

func FocusWindow(hwndUint uint64) bool {
	hwnd := uintptr(hwndUint)
	valid, _, _ := procIsWindow.Call(hwnd)
	if valid == 0 {
		return false
	}

	procAllowSetForegroundWindow.Call(uintptr(asfwAny))

	iconic, _, _ := procIsIconic.Call(hwnd)
	if iconic != 0 {
		procShowWindow.Call(hwnd, swRestore)
	} else {
		procShowWindow.Call(hwnd, swShow)
	}

	fgHwnd, _, _ := procGetForegroundWindow.Call()
	var fgPid, targetPid uint32
	fgThread, _, _ := procGetWindowThreadProcessId.Call(fgHwnd, uintptr(unsafe.Pointer(&fgPid)))
	targetThread, _, _ := procGetWindowThreadProcessId.Call(hwnd, uintptr(unsafe.Pointer(&targetPid)))
	curThread, _, _ := procGetCurrentThreadId.Call()

	if fgThread != 0 && fgThread != curThread {
		procAttachThreadInput.Call(curThread, fgThread, 1)
		defer procAttachThreadInput.Call(curThread, fgThread, 0)
	}
	if targetThread != 0 && targetThread != curThread {
		procAttachThreadInput.Call(curThread, targetThread, 1)
		defer procAttachThreadInput.Call(curThread, targetThread, 0)
	}

	// Tap and release Alt key if foreground lock resists activation
	sendTapVK(vkMenu)
	procBringWindowToTop.Call(hwnd)
	r1, _, _ := procSetForegroundWindow.Call(hwnd)
	if r1 == 0 {
		time.Sleep(30 * time.Millisecond)
		procSetForegroundWindow.Call(hwnd)
	}
	return true
}

func SendQuickSearch(source string, query string, pressEnter bool) {
	clean := strings.TrimSpace(query)
	if clean == "" {
		return
	}
	// Truncate overly long prompt text so search box matches cleanly
	runes := []rune(clean)
	if len(runes) > 36 {
		clean = string(runes[:36])
	}

	time.Sleep(140 * time.Millisecond)

	// Both Antigravity Desktop and Codex Desktop open Command/Conversation Palette with Ctrl+K
	sendChordVK(vkControl, vkK)
	time.Sleep(160 * time.Millisecond)

	// Select any pre-existing text and clear it
	sendChordVK(vkControl, vkA)
	time.Sleep(25 * time.Millisecond)
	sendTapVK(vkBack)
	time.Sleep(25 * time.Millisecond)

	// Type UTF-16 query directly without polluting user's clipboard
	sendUnicodeText(clean)

	if pressEnter {
		time.Sleep(200 * time.Millisecond)
		sendTapVK(vkReturn)
	}
}

func sendInputs(records []inputRecord) {
	if len(records) == 0 {
		return
	}
	procSendInput.Call(
		uintptr(len(records)),
		uintptr(unsafe.Pointer(&records[0])),
		unsafe.Sizeof(records[0]),
	)
}

func sendTapVK(vk uint16) {
	sendInputs([]inputRecord{
		{inputType: inputKeyboard, ki: keyboardInput{wVk: vk}},
		{inputType: inputKeyboard, ki: keyboardInput{wVk: vk, dwFlags: keyeventfKeyUp}},
	})
}

func sendChordVK(mod uint16, key uint16) {
	sendInputs([]inputRecord{
		{inputType: inputKeyboard, ki: keyboardInput{wVk: mod}},
		{inputType: inputKeyboard, ki: keyboardInput{wVk: key}},
		{inputType: inputKeyboard, ki: keyboardInput{wVk: key, dwFlags: keyeventfKeyUp}},
		{inputType: inputKeyboard, ki: keyboardInput{wVk: mod, dwFlags: keyeventfKeyUp}},
	})
}

func sendUnicodeText(s string) {
	units := utf16.Encode([]rune(s))
	var batch []inputRecord
	for _, u := range units {
		if u == '\r' || u == '\n' {
			continue
		}
		batch = append(batch,
			inputRecord{
				inputType: inputKeyboard,
				ki:        keyboardInput{wScan: u, dwFlags: keyeventfUnicode},
			},
			inputRecord{
				inputType: inputKeyboard,
				ki:        keyboardInput{wScan: u, dwFlags: keyeventfUnicode | keyeventfKeyUp},
			},
		)
	}
	sendInputs(batch)
}
