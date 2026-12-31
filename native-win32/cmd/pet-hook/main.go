package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"agent-pet/native-win32/internal/winapi"
)

type serverConfig struct {
	Port int `json:"port"`
}

type hookEnvelope struct {
	Source          string            `json:"source"`
	HookEvent       string            `json:"hookEvent"`
	ReceivedAt      int64             `json:"receivedAt"`
	HostPID         uint32            `json:"hostPid,omitempty"`
	HostExe         string            `json:"hostExe,omitempty"`
	HostHWND        uint64            `json:"hostHwnd,omitempty"`
	HostWindowTitle string            `json:"hostWindowTitle,omitempty"`
	Ancestors       []winapi.ProcInfo `json:"ancestors,omitempty"`
	Payload         json.RawMessage   `json:"payload"`
}

func resolveServerPort() int {
	home, err := os.UserHomeDir()
	if err == nil && home != "" {
		cfgPath := filepath.Join(home, ".agent-pet", "server.json")
		if raw, err := os.ReadFile(cfgPath); err == nil {
			var cfg serverConfig
			if json.Unmarshal(raw, &cfg) == nil && cfg.Port > 0 && cfg.Port < 65536 {
				return cfg.Port
			}
		}
	}
	return 47821
}

func emitSafeStdout(source, event string) {
	if strings.EqualFold(source, "antigravity") && strings.EqualFold(event, "Stop") {
		fmt.Println(`{"decision":"allow"}`)
		return
	}
	fmt.Println(`{}`)
}

func main() {
	source := flag.String("source", "antigravity", "Agent source: antigravity or codex")
	event := flag.String("event", "", "Lifecycle hook event name")
	flag.Parse()

	// Always fail-open with valid JSON stdout so we never block Antigravity or Codex.
	defer func() {
		_ = recover()
	}()

	rawInput, _ := io.ReadAll(io.LimitReader(os.Stdin, 2*1024*1024))
	trimmed := bytes.TrimSpace(rawInput)
	if len(trimmed) == 0 || !json.Valid(trimmed) {
		trimmed = []byte(`{}`)
	}

	var parsed map[string]any
	_ = json.Unmarshal(trimmed, &parsed)
	if *event == "" {
		if v, ok := parsed["hookEventName"].(string); ok && v != "" {
			*event = v
		} else if v, ok := parsed["hook_event_name"].(string); ok && v != "" {
			*event = v
		}
	}
	cwd := ""
	if v, ok := parsed["cwd"].(string); ok {
		cwd = v
	}

	procs := winapi.SnapshotProcesses()
	ppid := uint32(os.Getppid())
	ancestors := winapi.AncestorChain(ppid, procs, 12)
	hostWin := winapi.FindBestHostWindow(*source, 0, ppid, cwd, ancestors)

	env := hookEnvelope{
		Source:     strings.ToLower(*source),
		HookEvent:  *event,
		ReceivedAt: time.Now().UnixMilli(),
		HostPID:    ppid,
		Ancestors:  ancestors,
		Payload:    json.RawMessage(trimmed),
	}
	if len(ancestors) > 0 {
		env.HostExe = ancestors[0].ExeName
	}
	if hostWin != nil {
		env.HostHWND = hostWin.HWND
		env.HostWindowTitle = hostWin.Title
		if hostWin.ExeName != "" {
			env.HostExe = hostWin.ExeName
		}
	}

	body, err := json.Marshal(env)
	if err == nil {
		port := resolveServerPort()
		url := fmt.Sprintf("http://127.0.0.1:%d/api/hook-event", port)
		client := &http.Client{Timeout: 180 * time.Millisecond}
		req, reqErr := http.NewRequest(http.MethodPost, url, bytes.NewReader(body))
		if reqErr == nil {
			req.Header.Set("Content-Type", "application/json")
			if resp, doErr := client.Do(req); doErr == nil && resp != nil {
				_, _ = io.Copy(io.Discard, resp.Body)
				_ = resp.Body.Close()
			}
		}
	}

	emitSafeStdout(*source, *event)
}
