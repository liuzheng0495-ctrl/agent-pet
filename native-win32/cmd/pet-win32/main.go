package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"agent-pet/native-win32/internal/winapi"
)

type focusResult struct {
	OK           bool   `json:"ok"`
	Reason       string `json:"reason,omitempty"`
	MatchedHWND  uint64 `json:"matchedHwnd,omitempty"`
	MatchedPID   uint32 `json:"matchedPid,omitempty"`
	MatchedExe   string `json:"matchedExe,omitempty"`
	MatchedTitle string `json:"matchedTitle,omitempty"`
	Searched     bool   `json:"searched,omitempty"`
}

func main() {
	if len(os.Args) < 2 {
		fmt.Println(`{"ok":false,"reason":"missing_subcommand"}`)
		return
	}

	sub := os.Args[1]
	switch sub {
	case "list-windows":
		wins := winapi.ListVisibleWindows(nil)
		enc, _ := json.Marshal(wins)
		fmt.Println(string(enc))

	case "focus":
		fs := flag.NewFlagSet("focus", flag.ContinueOnError)
		source := fs.String("source", "antigravity", "antigravity or codex")
		hwnd := fs.Uint64("hwnd", 0, "Target HWND if known")
		pid := fs.Uint("pid", 0, "Target PID if known")
		workspace := fs.String("workspace", "", "Workspace folder path")
		query := fs.String("query", "", "Conversation search query for Ctrl+K")
		autoSearch := fs.Bool("auto-search", false, "Trigger Ctrl+K conversation search after focusing")
		autoEnter := fs.Bool("auto-enter", false, "Press Enter after typing query in Ctrl+K")
		_ = fs.Parse(os.Args[2:])

		win := winapi.FindBestHostWindow(*source, *hwnd, uint32(*pid), *workspace, nil)
		if win == nil {
			out, _ := json.Marshal(focusResult{
				OK:     false,
				Reason: "window_not_found",
			})
			fmt.Println(string(out))
			return
		}

		ok := winapi.FocusWindow(win.HWND)
		if !ok {
			out, _ := json.Marshal(focusResult{
				OK:     false,
				Reason: "focus_failed",
			})
			fmt.Println(string(out))
			return
		}

		searched := false
		if *autoSearch && *query != "" {
			winapi.SendQuickSearch(*source, *query, *autoEnter)
			searched = true
		}

		out, _ := json.Marshal(focusResult{
			OK:           true,
			MatchedHWND:  win.HWND,
			MatchedPID:   win.PID,
			MatchedExe:   win.ExeName,
			MatchedTitle: win.Title,
			Searched:     searched,
		})
		fmt.Println(string(out))

	default:
		fmt.Println(`{"ok":false,"reason":"unknown_subcommand"}`)
	}
}
