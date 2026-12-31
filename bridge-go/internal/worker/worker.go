package worker

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/Nicholas8889/job-hunting/bridge-go/internal/config"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/discovery"
	"github.com/Nicholas8889/job-hunting/bridge-go/internal/runner"
)

type DispatchedJob struct {
	ID         string `json:"id"`
	ClaimToken string `json:"claim_token"`
	TargetKind string `json:"target_kind"`
	Stage      string `json:"stage"`
	AIConfig   struct {
		CLI   string `json:"cli"`
		Model string `json:"model"`
	} `json:"ai_config"`
	Payload struct {
		Prompt     string            `json:"prompt"`
		SchemaName string            `json:"schema_name"`
		SchemaJSON map[string]any    `json:"schema_json"`
		WebSearch  bool              `json:"web_search"`
		TimeoutMs  int               `json:"timeout_ms"`
		Assets     []runner.JobAsset `json:"assets"`
	} `json:"payload"`
}

func RunLoop(ctx context.Context, cfg *config.Config, token string, version string) error {
	client := &http.Client{Timeout: 30 * time.Second}
	lastCapsAt := time.Time{}
	var caps discovery.Capabilities
	var capsHash string
	idleSince := time.Now()

	for {
		select {
		case <-ctx.Done():
			return nil
		default:
		}

		if time.Since(lastCapsAt) > 60*time.Second {
			caps = discovery.Discover(cfg.CapturedPATH)
			capsHash = discovery.HashCapabilities(caps)
			lastCapsAt = time.Now()
		}

		bodyMap := map[string]any{
			"bridge_version":    version,
			"capabilities":      caps,
			"capabilities_hash": capsHash,
		}
		payload, _ := json.Marshal(bodyMap)
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, cfg.ServerURL+"/api/agent/jobs/next", bytes.NewReader(payload))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("Content-Type", "application/json")

		resp, err := client.Do(req)
		if err != nil {
			sleepCtx(ctx, 15*time.Second)
			continue
		}
		if resp.StatusCode == http.StatusUnauthorized {
			_ = resp.Body.Close()
			return fmt.Errorf("device token rejected/revoked (401); run 'jh-bridge pair' again")
		}
		if resp.StatusCode == http.StatusNoContent {
			_ = resp.Body.Close()
			wait := 30 * time.Second
			if time.Since(idleSince) > 10*time.Minute {
				wait = 60 * time.Second
			}
			sleepCtx(ctx, wait)
			continue
		}
		var envelope struct {
			Job *DispatchedJob `json:"job"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&envelope)
		_ = resp.Body.Close()
		if envelope.Job == nil {
			sleepCtx(ctx, 30*time.Second)
			continue
		}

		idleSince = time.Now()
		handleJob(ctx, client, cfg, token, envelope.Job)
		sleepCtx(ctx, 2*time.Second)
	}
}

func handleJob(ctx context.Context, client *http.Client, cfg *config.Config, token string, job *DispatchedJob) {
	exe := discovery.FindExecutable(job.AIConfig.CLI, cfg.CapturedPATH)
	if exe == "" {
		postResult(ctx, client, cfg.ServerURL, token, job, "failed", nil, "model_unavailable", fmt.Sprintf("CLI %s not found on laptop", job.AIConfig.CLI))
		return
	}

	jobCtx, cancelJob := context.WithCancel(ctx)
	defer cancelJob()

	// Lease renewal + cancel polling goroutine every 30s
	done := make(chan struct{})
	go func() {
		defer close(done)
		ticker := time.NewTicker(30 * time.Second)
		defer ticker.Stop()
		seq := 1
		for {
			select {
			case <-jobCtx.Done():
				return
			case <-ticker.C:
				logBody, _ := json.Marshal(map[string]any{
					"claim_token":   job.ClaimToken,
					"seq":           seq,
					"progress_text": fmt.Sprintf("Menjalankan %s (%s)…", job.Stage, job.AIConfig.CLI),
				})
				seq++
				lreq, _ := http.NewRequestWithContext(jobCtx, http.MethodPost, cfg.ServerURL+"/api/agent/jobs/"+job.ID+"/log", bytes.NewReader(logBody))
				lreq.Header.Set("Authorization", "Bearer "+token)
				lreq.Header.Set("Content-Type", "application/json")
				lresp, lerr := client.Do(lreq)
				if lerr != nil {
					continue
				}
				var lout struct {
					Cancel bool `json:"cancel"`
				}
				_ = json.NewDecoder(lresp.Body).Decode(&lout)
				_ = lresp.Body.Close()
				if lout.Cancel || lresp.StatusCode == http.StatusConflict {
					cancelJob()
					return
				}
			}
		}
	}()

	res, errCode, err := runner.Execute(jobCtx, runner.RunRequest{
		CLI:        job.AIConfig.CLI,
		Model:      job.AIConfig.Model,
		Executable: exe,
		Prompt:     job.Payload.Prompt,
		SchemaJSON: job.Payload.SchemaJSON,
		WebSearch:  job.Payload.WebSearch,
		Timeout:    time.Duration(job.Payload.TimeoutMs) * time.Millisecond,
		Assets:     job.Payload.Assets,
	})
	cancelJob()
	<-done

	if jobCtx.Err() == context.Canceled && ctx.Err() == nil {
		postResult(ctx, client, cfg.ServerURL, token, job, "cancelled", nil, "", "")
		return
	}
	if err != nil {
		postResult(ctx, client, cfg.ServerURL, token, job, "failed", nil, errCode, err.Error())
		return
	}
	postResult(ctx, client, cfg.ServerURL, token, job, "succeeded", res, "", "")
}

func postResult(ctx context.Context, client *http.Client, serverURL, token string, job *DispatchedJob, status string, result map[string]any, errCode, errMsg string) {
	body := map[string]any{
		"claim_token": job.ClaimToken,
		"status":      status,
	}
	if result != nil {
		body["result_inline"] = result
	}
	if errCode != "" {
		body["error_code"] = errCode
	}
	if errMsg != "" {
		body["error_message"] = errMsg
	}
	raw, _ := json.Marshal(body)
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, serverURL+"/api/agent/jobs/"+job.ID+"/result", bytes.NewReader(raw))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	if resp, err := client.Do(req); err == nil {
		_ = resp.Body.Close()
	}
}

func sleepCtx(ctx context.Context, d time.Duration) {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
	case <-t.C:
	}
}
