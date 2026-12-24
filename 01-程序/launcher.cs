using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace MagpieTavern
{
    internal static class Program
    {
        private const string Url = "http://127.0.0.1:8787";
        private const int Port = 8787;

        private static string appDir;
        private static Process serverProc;
        private static StreamWriter logWriter;
        private static Label statusLabel;
        private static Label titleLabel;
        private static Button minBtn;
        private static Form mainForm;
        private static bool preferBrowser = true;

        private static string IniPath
        {
            get { return Path.Combine(appDir == null ? "." : appDir, @"runtime\launcher.ini"); }
        }

        private static void LoadIni()
        {
            try
            {
                foreach (string line in File.ReadAllLines(IniPath))
                {
                    string[] kv = line.Split('=');
                    if (kv.Length == 2 && kv[0].Trim() == "browser") preferBrowser = kv[1].Trim() != "0";
                }
            }
            catch { }
        }

        private static void SaveIni()
        {
            try { File.WriteAllText(IniPath, "browser=" + (preferBrowser ? "1" : "0") + "\r\n", new UTF8Encoding(false)); }
            catch { }
        }

        private static readonly object logLock = new object();

        private static void Log(string msg)
        {
            try
            {
                string p = Path.Combine(appDir == null ? "." : appDir, @"runtime\launcher.log");
                lock (logLock)
                {
                    File.AppendAllText(p, DateTime.Now.ToString("HH:mm:ss.fff") + "  " + msg + Environment.NewLine, new UTF8Encoding(false));
                }
            }
            catch { }
        }

        [STAThread]
        private static void Main(string[] args)
        {
            appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            LoadIni();
            try { File.WriteAllText(Path.Combine(appDir, @"runtime\launcher.log"), "", new UTF8Encoding(false)); }
            catch { }
            Log("启动器开始运行：" + appDir + " 参数=" + (args == null || args.Length == 0 ? "(无)" : string.Join(" ", args)));
            try
            {
                if (args != null && args.Length > 0 && args[0] == "--selftest")
                {
                    RunSelfTest();
                    return;
                }
                Run();
            }
            catch (Exception ex)
            {
                Log("致命错误：" + ex.ToString());
                MessageBox.Show("启动器出错：" + ex.Message, "喜鹊酒馆", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }

        private static void RunSelfTest()
        {
            Log("自检：启动前健康检查 = " + Healthy());
            if (!Healthy())
            {
                Log("自检：启动 node = " + StartServer());
                for (int i = 0; i < 80; i++)
                {
                    Thread.Sleep(200);
                    if (Healthy()) { Log("自检：服务就绪，用时约 " + ((i + 1) * 200) + " ms"); break; }
                }
            }
            Log("自检：启动后健康检查 = " + Healthy());
            Log("自检：首页字节数 = " + FetchLength(Url + "/"));
            string b = FindBrowser();
            Log("自检：可用浏览器 = " + (b == null ? "无（将用默认浏览器）" : b));
            Log("自检：node 进程 pid = " + (serverProc == null ? 0 : serverProc.Id));
            StopServer();
            Thread.Sleep(300);
            Log("自检：停止后健康检查 = " + Healthy());
            Log("自检结束");
        }

        private static int FetchLength(string url)
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Timeout = 3000;
                req.Proxy = null;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    return sr.ReadToEnd().Length;
                }
            }
            catch (Exception ex)
            {
                Log("取页面失败：" + ex.Message);
                return -1;
            }
        }

        private static string FindBrowser()
        {
            string[] candidates = new string[]
            {
                @"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
                @"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe"),
                @"C:\Program Files\Google\Chrome\Application\chrome.exe",
                @"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe"
            };
            foreach (string p in candidates) if (File.Exists(p)) return p;
            return null;
        }

        private static void Run()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            bool createdNew;
            using (Mutex mtx = new Mutex(true, "Local\\MagpieTavernLauncher_v1", out createdNew))
            {
                if (!createdNew)
                {
                    Log("已有实例在运行，直接退出");
                    return;
                }

                mainForm = BuildForm();
                Log("主窗口已创建");
                mainForm.Shown += delegate { Bootstrap(); };
                Application.Run(mainForm);
                Log("主窗口已关闭");
                StopServer();
            }
        }

        // ---------------- 界面 ----------------

        private static Form BuildForm()
        {
            Form f = new Form();
            f.Text = "喜鹊酒馆 · Magpie Tavern";
            f.ClientSize = new Size(500, 320);
            f.StartPosition = FormStartPosition.CenterScreen;
            f.FormBorderStyle = FormBorderStyle.FixedSingle;
            f.MaximizeBox = false;
            f.BackColor = Color.FromArgb(20, 16, 14);
            f.ForeColor = Color.FromArgb(236, 228, 218);
            f.Font = new Font("Microsoft YaHei UI", 9.75f, FontStyle.Regular);
            try { f.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
            catch { }

            Panel hero = new Panel();
            hero.Dock = DockStyle.Top;
            hero.Height = 104;
            hero.Paint += HeroPaint;
            f.Controls.Add(hero);

            titleLabel = new Label();
            titleLabel.Text = "喜鹊酒馆";
            titleLabel.Font = new Font("Microsoft YaHei UI", 22f, FontStyle.Bold);
            titleLabel.ForeColor = Color.FromArgb(244, 232, 216);
            titleLabel.BackColor = Color.Transparent;
            titleLabel.AutoSize = true;
            titleLabel.Location = new Point(24, 20);
            hero.Controls.Add(titleLabel);

            Label sub = new Label();
            sub.Text = "角色卡 · 世界书 · Magpie 决定输出模型";
            sub.Font = new Font("Microsoft YaHei UI", 9.5f);
            sub.ForeColor = Color.FromArgb(170, 150, 132);
            sub.BackColor = Color.Transparent;
            sub.AutoSize = true;
            sub.Location = new Point(27, 66);
            hero.Controls.Add(sub);

            statusLabel = new Label();
            statusLabel.Text = "准备中……";
            statusLabel.ForeColor = Color.FromArgb(155, 139, 126);
            statusLabel.AutoSize = false;
            statusLabel.Location = new Point(24, 122);
            statusLabel.Size = new Size(452, 24);
            f.Controls.Add(statusLabel);

            Label urlLabel = new Label();
            urlLabel.Text = Url;
            urlLabel.Font = new Font("Consolas", 10f);
            urlLabel.ForeColor = Color.FromArgb(217, 160, 91);
            urlLabel.AutoSize = true;
            urlLabel.Location = new Point(24, 150);
            f.Controls.Add(urlLabel);

            minBtn = MakeButton("最小化到任务栏", true);
            minBtn.Location = new Point(24, 196);
            minBtn.Size = new Size(240, 46);
            minBtn.Enabled = false;
            minBtn.Click += delegate { f.WindowState = FormWindowState.Minimized; };
            f.Controls.Add(minBtn);

            Button stopBtn = MakeButton("停止并退出", false);
            stopBtn.Location = new Point(276, 196);
            stopBtn.Size = new Size(200, 46);
            stopBtn.Click += delegate { f.Close(); };
            f.Controls.Add(stopBtn);

            Label tip = new Label();
            tip.Text = "关闭本窗口 = 停止服务。打开酒馆：双击桌面「喜鹊酒馆（浏览器）」。";
            tip.ForeColor = Color.FromArgb(120, 106, 94);
            tip.AutoSize = false;
            tip.Size = new Size(452, 48);
            tip.Location = new Point(24, 252);
            f.Controls.Add(tip);

            f.FormClosing += delegate { StopServer(); };
            return f;
        }

        private static void HeroPaint(object sender, PaintEventArgs e)
        {
            Rectangle r = ((Panel)sender).ClientRectangle;
            using (LinearGradientBrush b = new LinearGradientBrush(
                new Rectangle(0, 0, Math.Max(1, r.Width), Math.Max(1, r.Height)),
                Color.FromArgb(46, 33, 25), Color.FromArgb(20, 16, 14), LinearGradientMode.Vertical))
            {
                e.Graphics.FillRectangle(b, r);
            }
            using (Pen p = new Pen(Color.FromArgb(217, 160, 91), 2))
            {
                e.Graphics.DrawLine(p, 24, r.Height - 3, 96, r.Height - 3);
            }
        }

        private static Button MakeButton(string text, bool primary)
        {
            Button b = new Button();
            b.Text = text;
            b.FlatStyle = FlatStyle.Flat;
            b.FlatAppearance.BorderSize = primary ? 0 : 1;
            b.FlatAppearance.BorderColor = Color.FromArgb(53, 43, 37);
            b.BackColor = primary ? Color.FromArgb(224, 170, 102) : Color.FromArgb(27, 22, 19);
            b.ForeColor = primary ? Color.FromArgb(26, 18, 8) : Color.FromArgb(236, 228, 218);
            b.Font = new Font("Microsoft YaHei UI", 11f, primary ? FontStyle.Bold : FontStyle.Regular);
            b.Cursor = Cursors.Hand;
            b.UseVisualStyleBackColor = false;
            return b;
        }

        private static void SetStatus(string text)
        {
            if (mainForm == null || mainForm.IsDisposed) return;
            if (mainForm.InvokeRequired)
            {
                mainForm.BeginInvoke((MethodInvoker)delegate { statusLabel.Text = text; });
                return;
            }
            statusLabel.Text = text;
        }

        // ---------------- 启动流程 ----------------

        private static async void Bootstrap()
        {
            Log("开始引导");
            SetStatus("正在检查本地服务……");
            if (await Task.Run(() => Healthy()))
            {
                Log("检测到服务已在运行");
                SetStatus("服务已在运行，正在打开……");
                minBtn.Enabled = true;
                AfterReady();
                return;
            }

            Log("服务未运行，开始启动 node");
            SetStatus("正在启动服务……");
            if (!StartServer())
            {
                Log("启动 node 失败");
                SetStatus("启动失败：找不到运行环境（runtime\\node.exe）");
                MessageBox.Show(
                    "没有找到 runtime\\node.exe。\n\n把 Node.js 的 node.exe 放到 runtime 目录，\n或者安装 Node.js 18+ 后重新打开。",
                    "喜鹊酒馆", MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }

            for (int i = 0; i < 80; i++)
            {
                await Task.Delay(200);
                if (await Task.Run(() => Healthy()))
                {
                    Log("服务就绪，用时约 " + ((i + 1) * 200) + " ms");
                    SetStatus("已就绪 · 服务运行在本机");
                    minBtn.Enabled = true;
                    AfterReady();
                    return;
                }
            }

            Log("启动超时");
            SetStatus("启动超时，请查看 runtime\\server.log");
        }

        private static async void AfterReady()
        {
            SetStatus("已就绪 · 双击桌面「喜鹊酒馆（浏览器）」开始使用");
            await Task.Delay(1500);
            try
            {
                if (mainForm != null && !mainForm.IsDisposed)
                    mainForm.WindowState = FormWindowState.Minimized;
            }
            catch { }
        }

        private static bool Healthy()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(Url + "/api/health");
                req.Timeout = 900;
                req.ReadWriteTimeout = 900;
                req.Proxy = null;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    return sr.ReadToEnd().IndexOf("\"ok\":true", StringComparison.Ordinal) >= 0;
                }
            }
            catch
            {
                return false;
            }
        }

        private static bool StartServer()
        {
            string node = Path.Combine(appDir, @"runtime\node.exe");
            if (!File.Exists(node)) node = "node";

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = node;
            psi.Arguments = "\"" + Path.Combine(appDir, "server.js") + "\"";
            psi.WorkingDirectory = appDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            try
            {
                UTF8Encoding u8 = new UTF8Encoding(false);
                psi.StandardOutputEncoding = u8;
                psi.StandardErrorEncoding = u8;
            }
            catch { }
            try { psi.EnvironmentVariables["PORT"] = Port.ToString(); }
            catch { }

            try
            {
                serverProc = Process.Start(psi);
                Log("node 已启动 pid=" + serverProc.Id + " exe=" + node);
                string logPath = Path.Combine(appDir, @"runtime\server.log");
                logWriter = new StreamWriter(logPath, false, new UTF8Encoding(false));
                logWriter.AutoFlush = true;
                serverProc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null && logWriter != null) { try { logWriter.WriteLine(e.Data); } catch { } }
                };
                serverProc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                {
                    if (e.Data != null && logWriter != null) { try { logWriter.WriteLine(e.Data); } catch { } }
                };
                serverProc.BeginOutputReadLine();
                serverProc.BeginErrorReadLine();
                return true;
            }
            catch (Exception ex)
            {
                Log("node 启动异常：" + ex.Message);
                return false;
            }
        }

        private static void StopServer()
        {
            try
            {
                if (serverProc != null && !serverProc.HasExited)
                {
                    serverProc.Kill();
                    serverProc.WaitForExit(3000);
                }
            }
            catch { }

            int pid = PidOnPort(Port);
            if (pid > 0)
            {
                try { Process.GetProcessById(pid).Kill(); }
                catch { }
            }

            try { if (logWriter != null) logWriter.Close(); }
            catch { }
        }

        private static int PidOnPort(int port)
        {
            try
            {
                ProcessStartInfo psi = new ProcessStartInfo("netstat", "-ano -p tcp");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardOutput = true;
                using (Process p = Process.Start(psi))
                {
                    string outp = p.StandardOutput.ReadToEnd();
                    p.WaitForExit(4000);
                    string[] lines = outp.Split('\n');
                    foreach (string raw in lines)
                    {
                        string line = raw.Trim();
                        if (line.Length == 0) continue;
                        if (line.IndexOf(":" + port, StringComparison.Ordinal) < 0) continue;
                        if (line.IndexOf("LISTENING", StringComparison.OrdinalIgnoreCase) < 0) continue;
                        string[] parts = Regex.Split(line, "\\s+");
                        int pid;
                        if (int.TryParse(parts[parts.Length - 1], out pid)) return pid;
                    }
                }
            }
            catch { }
            return 0;
        }
    }
}
