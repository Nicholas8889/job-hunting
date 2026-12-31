package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"os/signal"
	"syscall"

	"github.com/Nicholas8889/job-hunting/bridge-go/internal/config"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/discovery"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/keyring"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/lock"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/logutil"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/pair"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/runner"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/service"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/worker"
)

var version = "0.1.0"

func main() {
	sub := "setup"
	args := os.Args[1:]
	if len(args) > 0 && args[0] != "" && args[0][0] != '-' {
		sub = args[0]
		args = args[1:]
	}

	switch sub {
	case "version":
		if len(args) > 0 && args[0] == "--json" {
			b, _ := json.Marshal(map[string]string{"version": version})
			fmt.Println(string(b))
		} else {
			fmt.Printf("jh-bridge %s\n", version)
		}
	case "status", "doctor":
		cfg, err := config.Load()
		if err != nil {
			fatal(err)
		}
		caps := discovery.Discover(cfg.CapturedPATH)
		_, tokenErr := keyring.GetToken()
		dataDir, logPath, _ := config.EnsureDirs()
		fmt.Printf("Version : %s\nServer  : %s\nDevice  : %s (%s)\nPaired  : %v\nDataDir : %s\nLogFile : %s\n", version, cfg.ServerURL, cfg.DeviceName, cfg.DeviceID, tokenErr == nil, dataDir, logPath)
		for _, c := range caps.CLIs {
			fmt.Printf("CLI %-5s: installed=%v version=%q models=%d\n", c.ID, c.Installed, c.Version, len(c.Models))
		}
		fmt.Printf("Chrome  : %v\n", caps.ChromeAvailable)
	case "logs":
		_, logPath, err := config.EnsureDirs()
		if err != nil {
			fatal(err)
		}
		raw, err := os.ReadFile(logPath)
		if err != nil {
			fmt.Printf("Belum ada log di %s\n", logPath)
			return
		}
		fmt.Print(string(raw))
	case "install-service":
		exe, err := os.Executable()
		if err != nil {
			fatal(err)
		}
		loc, err := service.Install(exe)
		if err != nil {
			fatal(err)
		}
		fmt.Printf("Autostart service terpasang: %s\n", loc)
	case "pair":
		fs := flag.NewFlagSet("pair", flag.ExitOnError)
		serverFlag := fs.String("server", "", "Web app server URL (HTTPS)")
		allowHTTP := fs.Bool("allow-http-localhost", false, "Allow HTTP localhost for local testing")
		_ = fs.Parse(args)
		cfg, err := config.Load()
		if err != nil {
			fatal(err)
		}
		target := *serverFlag
		if target == "" {
			target = cfg.ServerURL
		}
		if target == "" {
			fatal(fmt.Errorf("server URL wajib diisi: jh-bridge pair --server https://<app>.vercel.app"))
		}
		validURL, err := config.ValidateServerURL(target, *allowHTTP)
		if err != nil {
			fatal(err)
		}
		cfg.ServerURL = validURL
		cfg.CapturedPATH = os.Getenv("PATH")
		if err := config.Save(cfg); err != nil {
			fatal(err)
		}
		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()
		if err := pair.RunDevicePairing(ctx, cfg, version); err != nil {
			fatal(err)
		}
	case "run", "setup":
		fs := flag.NewFlagSet(sub, flag.ExitOnError)
		serverFlag := fs.String("server", "", "Web app server URL (HTTPS)")
		allowHTTP := fs.Bool("allow-http-localhost", false, "Allow HTTP localhost for local testing")
		_ = fs.Parse(args)

		dataDir, logPath, err := config.EnsureDirs()
		if err != nil {
			fatal(err)
		}
		logger := logutil.NewRotatingWriter(logPath)
		l, err := lock.Acquire(dataDir)
		if err != nil {
			fatal(err)
		}
		defer l.Release()
		runner.SweepStaleTempDirs()

		cfg, err := config.Load()
		if err != nil {
			fatal(err)
		}
		if *serverFlag != "" {
			validURL, err := config.ValidateServerURL(*serverFlag, *allowHTTP)
			if err != nil {
				fatal(err)
			}
			cfg.ServerURL = validURL
			cfg.CapturedPATH = os.Getenv("PATH")
			if err := config.Save(cfg); err != nil {
				fatal(err)
			}
		}

		ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
		defer stop()

		token, err := keyring.GetToken()
		if err != nil {
			if cfg.ServerURL == "" {
				fatal(fmt.Errorf("belum terhubung — jalankan: jh-bridge setup --server https://<app>.vercel.app"))
			}
			if perr := pair.RunDevicePairing(ctx, cfg, version); perr != nil {
				fatal(perr)
			}
			token, err = keyring.GetToken()
			if err != nil {
				fatal(err)
			}
		}
		startMsg := fmt.Sprintf("[jh-bridge %s] Listening for jobs from %s\n", version, cfg.ServerURL)
		fmt.Print(startMsg)
		_, _ = logger.Write([]byte(startMsg))
		if err := worker.RunLoop(ctx, cfg, token, version); err != nil {
			_, _ = logger.Write([]byte(fmt.Sprintf("[error] %v\n", err)))
			fatal(err)
		}
	case "uninstall":
		_ = service.Uninstall()
		keyring.DeleteToken()
		fmt.Println("Autostart service removed and device token cleared.")
	default:
		fmt.Fprintf(os.Stderr, "Unknown command: %s\nUsage: jh-bridge [setup|pair|run|status|doctor|logs|install-service|uninstall|version]\n", sub)
		os.Exit(1)
	}
}

func fatal(err error) {
	fmt.Fprintf(os.Stderr, "[jh-bridge] %v\n", err)
	os.Exit(1)
}
