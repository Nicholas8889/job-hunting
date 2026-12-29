using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace JobHuntingLauncher
{
    static class Program
    {
        private static readonly object LogLock = new object();

        [STAThread]
        static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string appDir = ResolveAppDirectory();
            if (appDir == null)
            {
                MessageBox.Show(
                    "Could not find Job Hunting app server (dist-server\\server\\index.js).\n\n" +
                    "Please make sure you built the project with 'npm run build' in D:\\Job Hunting\\app.",
                    "Job Hunting — Missing Build",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            string portStr = Environment.GetEnvironmentVariable("PORT");
            int port = 3456;
            if (!string.IsNullOrEmpty(portStr))
            {
                int parsedPort;
                if (int.TryParse(portStr, out parsedPort) && parsedPort > 0 && parsedPort <= 65535)
                {
                    port = parsedPort;
                }
            }

            string baseUrl = "http://127.0.0.1:" + port;
            string healthUrl = baseUrl + "/api/health";
            string dataDir = Path.Combine(appDir, "data");
            Directory.CreateDirectory(dataDir);
            string logPath = Path.Combine(dataDir, "launcher.log");

            Process serverProc = null;
            bool startedServerByUs = false;

            try
            {
                if (!CheckHealth(healthUrl, 600))
                {
                    string nodeExe = FindNodeExecutable();
                    if (nodeExe == null)
                    {
                        MessageBox.Show(
                            "Could not find Node.js (node.exe) on this computer.\n\n" +
                            "Please install Node.js v20+ and make sure it is available in PATH.",
                            "Job Hunting — Node.js Missing",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }

                    AppendLog(logPath, "=== Launching Job Hunting Server (" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + ") ===");
                    serverProc = StartServerProcess(nodeExe, appDir, port, logPath);
                    startedServerByUs = true;

                    bool ready = WaitForServer(healthUrl, serverProc, 15000);
                    if (!ready)
                    {
                        string tail = ReadLogTail(logPath, 20);
                        string reason = serverProc.HasExited
                            ? "The server process exited unexpectedly (code " + serverProc.ExitCode + ")."
                            : "Timed out waiting for server at " + healthUrl + ".";

                        KillProcessTree(serverProc);
                        startedServerByUs = false;

                        MessageBox.Show(
                            reason + "\n\nLog (" + logPath + "):\n" + tail,
                            "Job Hunting — Failed to Start",
                            MessageBoxButtons.OK,
                            MessageBoxIcon.Error
                        );
                        return;
                    }
                }

                string browserExe = FindBrowserExecutable();
                if (browserExe != null)
                {
                    string profileDir = Path.Combine(dataDir, "app-window-profile");
                    Directory.CreateDirectory(profileDir);

                    ProcessStartInfo bsi = new ProcessStartInfo();
                    bsi.FileName = browserExe;
                    bsi.Arguments =
                        "--app=" + baseUrl + " " +
                        "--user-data-dir=\"" + profileDir + "\" " +
                        "--window-size=1440,900 " +
                        "--no-first-run " +
                        "--no-default-browser-check";
                    bsi.UseShellExecute = false;

                    using (Process browserProc = Process.Start(bsi))
                    {
                        if (browserProc != null)
                        {
                            browserProc.WaitForExit();
                        }
                    }
                }
                else
                {
                    // Fallback: open default browser and keep launcher minimal dialog open so server stays alive
                    Process.Start(baseUrl);
                    MessageBox.Show(
                        "Job Hunting is running at " + baseUrl + ".\n\nClick OK when you want to stop the local server.",
                        "Job Hunting — Running",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Information
                    );
                }
            }
            catch (Exception ex)
            {
                AppendLog(logPath, "[launcher error] " + ex.ToString());
                MessageBox.Show(
                    "Unexpected launcher error:\n" + ex.Message,
                    "Job Hunting — Error",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
            finally
            {
                if (startedServerByUs && serverProc != null)
                {
                    try
                    {
                        if (!serverProc.HasExited)
                        {
                            AppendLog(logPath, "=== Stopping Job Hunting Server (" + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + ") ===");
                            KillProcessTree(serverProc);
                        }
                    }
                    catch
                    {
                        // Ignore cleanup errors during shutdown
                    }
                    finally
                    {
                        serverProc.Dispose();
                    }
                }
            }
        }

        private static string ResolveAppDirectory()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory;
            string[] candidates = new string[]
            {
                Path.Combine(exeDir, "app"),
                exeDir,
                @"D:\Job Hunting\app"
            };

            foreach (string candidate in candidates)
            {
                string serverEntry = Path.Combine(candidate, "dist-server", "server", "index.js");
                if (File.Exists(serverEntry))
                {
                    return Path.GetFullPath(candidate);
                }
            }
            return null;
        }

        private static string FindNodeExecutable()
        {
            string fromPath = FindInPath("node.exe");
            if (fromPath != null) return fromPath;

            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe")
            };

            foreach (string path in candidates)
            {
                if (File.Exists(path)) return path;
            }
            return null;
        }

        private static string FindBrowserExecutable()
        {
            string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            string pf = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            string pf86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);

            string[] candidates = new string[]
            {
                Path.Combine(pf, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
                Path.Combine(pf86, "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(pf, "Microsoft", "Edge", "Application", "msedge.exe")
            };

            foreach (string path in candidates)
            {
                if (File.Exists(path)) return path;
            }
            return null;
        }

        private static string FindInPath(string fileName)
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH");
            if (string.IsNullOrEmpty(pathEnv)) return null;
            string[] dirs = pathEnv.Split(';');
            foreach (string dir in dirs)
            {
                if (string.IsNullOrEmpty(dir)) continue;
                try
                {
                    string full = Path.Combine(dir.Trim(), fileName);
                    if (File.Exists(full)) return full;
                }
                catch
                {
                    // Skip malformed PATH entries
                }
            }
            return null;
        }

        private static Process StartServerProcess(string nodeExe, string appDir, int port, string logPath)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = nodeExe;
            psi.Arguments = "dist-server\\server\\index.js";
            psi.WorkingDirectory = appDir;
            psi.CreateNoWindow = true;
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.EnvironmentVariables["PORT"] = port.ToString();

            Process proc = new Process();
            proc.StartInfo = psi;
            proc.EnableRaisingEvents = true;
            proc.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (!string.IsNullOrEmpty(e.Data))
                {
                    AppendLog(logPath, e.Data);
                }
            };
            proc.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e)
            {
                if (!string.IsNullOrEmpty(e.Data))
                {
                    AppendLog(logPath, "[stderr] " + e.Data);
                }
            };

            proc.Start();
            proc.BeginOutputReadLine();
            proc.BeginErrorReadLine();
            return proc;
        }

        private static bool WaitForServer(string healthUrl, Process serverProc, int timeoutMs)
        {
            Stopwatch sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < timeoutMs)
            {
                if (serverProc.HasExited)
                {
                    return false;
                }
                if (CheckHealth(healthUrl, 500))
                {
                    return true;
                }
                Thread.Sleep(150);
            }
            return false;
        }

        private static bool CheckHealth(string healthUrl, int timeoutMs)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(healthUrl);
                req.Method = "GET";
                req.Timeout = timeoutMs;
                req.ReadWriteTimeout = timeoutMs;
                req.Proxy = null;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    return resp.StatusCode == HttpStatusCode.OK;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void KillProcessTree(Process proc)
        {
            try
            {
                if (proc == null || proc.HasExited) return;

                ProcessStartInfo tki = new ProcessStartInfo();
                tki.FileName = "taskkill";
                tki.Arguments = "/T /F /PID " + proc.Id;
                tki.CreateNoWindow = true;
                tki.UseShellExecute = false;
                using (Process tk = Process.Start(tki))
                {
                    if (tk != null) tk.WaitForExit(4000);
                }
            }
            catch
            {
                // Fallback below
            }

            try
            {
                if (proc != null && !proc.HasExited)
                {
                    proc.Kill();
                }
            }
            catch
            {
                // Ignore if already exited
            }
        }

        private static void AppendLog(string logPath, string line)
        {
            lock (LogLock)
            {
                try
                {
                    File.AppendAllText(logPath, line + Environment.NewLine, Encoding.UTF8);
                }
                catch
                {
                    // Avoid crashing launcher on log contention
                }
            }
        }

        private static string ReadLogTail(string logPath, int maxLines)
        {
            try
            {
                if (!File.Exists(logPath)) return "(no log output)";
                string[] lines = File.ReadAllLines(logPath);
                if (lines.Length == 0) return "(empty log)";
                int start = Math.Max(0, lines.Length - maxLines);
                List<string> tail = new List<string>();
                for (int i = start; i < lines.Length; i++)
                {
                    tail.Add(lines[i]);
                }
                return string.Join(Environment.NewLine, tail.ToArray());
            }
            catch
            {
                return "(unable to read log)";
            }
        }
    }
}
