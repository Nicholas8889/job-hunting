package pair

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os/exec"
	"runtime"
	"time"

	"github.com/Nicholas8889/job-hunting/bridge-go/internal/config"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/discovery"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/keyring"
)

type initResponse struct {
	DeviceCode      string `json:"device_code"`
	UserCode        string `json:"user_code"`
	VerificationURL string `json:"verification_url"`
	IntervalSec     int    `json:"interval_sec"`
	ExpiresIn       int    `json:"expires_in"`
}

type pollResponse struct {
	Status      string `json:"status"`
	DeviceID    string `json:"device_id"`
	DeviceToken string `json:"device_token"`
	DeviceName  string `json:"device_name"`
}

func openBrowser(rawURL string) {
	switch runtime.GOOS {
	case "darwin":
		_ = exec.Command("open", rawURL).Start()
	case "windows":
		_ = exec.Command("rundll32", "url.dll,FileProtocolHandler", rawURL).Start()
	default:
		_ = exec.Command("xdg-open", rawURL).Start()
	}
}

func RunDevicePairing(ctx context.Context, cfg *config.Config, version string) error {
	caps := discovery.Discover(cfg.CapturedPATH)
	var preview []string
	for _, c := range caps.CLIs {
		if c.Installed {
			preview = append(preview, c.ID)
		}
	}
	if caps.ChromeAvailable {
		preview = append(preview, "chrome")
	}

	initBody, _ := json.Marshal(map[string]any{
		"device_name":    cfg.DeviceName,
		"os":             mapOS(runtime.GOOS),
		"arch":           runtime.GOARCH,
		"bridge_version": version,
		"clis_preview":   preview,
	})
	client := &http.Client{Timeout: 15 * time.Second}
	resp, err := client.Post(cfg.ServerURL+"/api/agent/pair/init", "application/json", bytes.NewReader(initBody))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		return fmt.Errorf("pair/init failed with status %d", resp.StatusCode)
	}
	var initData initResponse
	if err := json.NewDecoder(resp.Body).Decode(&initData); err != nil {
		return err
	}

	fmt.Printf("\nKode verifikasi: %s\n", initData.UserCode)
	fmt.Printf("Buka URL berikut di browser untuk menyetujui laptop ini:\n  %s\n\n", initData.VerificationURL)
	openBrowser(initData.VerificationURL)

	interval := time.Duration(initData.IntervalSec) * time.Second
	if interval < 3*time.Second {
		interval = 3 * time.Second
	}
	deadline := time.Now().Add(time.Duration(initData.ExpiresIn) * time.Second)
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(interval):
		}
		pollBody, _ := json.Marshal(map[string]string{"device_code": initData.DeviceCode})
		pr, perr := client.Post(cfg.ServerURL+"/api/agent/pair/poll", "application/json", bytes.NewReader(pollBody))
		if perr != nil {
			continue
		}
		var p pollResponse
		_ = json.NewDecoder(pr.Body).Decode(&p)
		_ = pr.Body.Close()
		switch p.Status {
		case "approved":
			if err := keyring.SetToken(p.DeviceToken); err != nil {
				return err
			}
			cfg.DeviceID = p.DeviceID
			cfg.DeviceName = p.DeviceName
			if err := config.Save(cfg); err != nil {
				return err
			}
			fmt.Printf("Berhasil terhubung sebagai %s (%s)!\n", p.DeviceName, p.DeviceID)
			return nil
		case "denied":
			return fmt.Errorf("pairing ditolak di browser")
		case "expired":
			return fmt.Errorf("kode pairing kedaluwarsa")
		}
	}
	return fmt.Errorf("pairing timed out")
}

func mapOS(goos string) string {
	switch goos {
	case "darwin":
		return "macos"
	case "windows":
		return "windows"
	default:
		return "linux"
	}
}
