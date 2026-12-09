using System.Globalization;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace DS3Bridge
{
    /// <summary>Small HTTP server (no admin rights needed). Serves the phone app and the /api/ data.</summary>
    public class WebServer
    {
        readonly int port;
        readonly Dictionary<string, byte[]> files = new Dictionary<string, byte[]>(StringComparer.OrdinalIgnoreCase);
        TcpListener listener;
        public long Requests;
        static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        static readonly JsonSerializerOptions J = new JsonSerializerOptions
        {
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            PropertyNameCaseInsensitive = true,
            NumberHandling = JsonNumberHandling.AllowReadingFromString,
            DefaultIgnoreCondition = JsonIgnoreCondition.Never
        };

        public WebServer(int port)
        {
            this.port = port;
            var asm = Assembly.GetExecutingAssembly();
            foreach (var name in asm.GetManifestResourceNames())
            {
                var n = name.Replace('\\', '/');
                int i = n.IndexOf("www/", StringComparison.OrdinalIgnoreCase);
                if (i < 0) continue;
                using (var st = asm.GetManifestResourceStream(name))
                using (var ms = new MemoryStream()) { st.CopyTo(ms); files["/" + n.Substring(i + 4)] = ms.ToArray(); }
            }
        }

        public void Start()
        {
            listener = new TcpListener(IPAddress.Any, port);
            for (int i = 0; ; i++)
            {
                try { listener.Start(); break; }
                catch (SocketException) { if (i >= 20) throw; Thread.Sleep(500); }
            }
            new Thread(() =>
            {
                while (true)
                {
                    try { var c = listener.AcceptTcpClient(); ThreadPool.QueueUserWorkItem(_ => Handle(c)); }
                    catch { Thread.Sleep(100); }
                }
            }) { IsBackground = true, Name = "http" }.Start();
        }

        public void Stop() { try { listener.Stop(); } catch { } }

        void Handle(TcpClient c)
        {
            try
            {
                using (c)
                {
                    c.ReceiveTimeout = 5000; c.SendTimeout = 10000;
                    var st = c.GetStream();
                    for (int req = 0; req < 200; req++)
                    {
                        var head = ReadHead(st);
                        if (head == null) return;
                        Interlocked.Increment(ref Requests);
                        var first = head.Split(new[] { "\r\n" }, StringSplitOptions.None)[0].Split(' ');
                        if (first.Length < 2) return;
                        string method = first[0].ToUpperInvariant();
                        string path = first[1], query = "";
                        int q = path.IndexOf('?');
                        if (q >= 0) { query = path.Substring(q + 1); path = path.Substring(0, q); }
                        path = Uri.UnescapeDataString(path);
                        var qs = ParseQuery(query);
                        bool local = c.Client.RemoteEndPoint is IPEndPoint rep && IPAddress.IsLoopback(rep.Address);
                        string ip = c.Client.RemoteEndPoint is IPEndPoint rip ? rip.Address.ToString() : "?";

                        if (method == "OPTIONS") { Send(st, 204, "text/plain", new byte[0]); continue; }

                        if (method == "POST")
                        {
                            var body = ReadBody(st, head);
                            object res;
                            switch (path)
                            {
                                case "/api/note": res = Note(body); break;
                                case "/api/unlock":
                                    {
                                        // Right password: hand over the settings (they are never sent without it).
                                        var why = Auth(local, ip, body);
                                        if (why != null) res = new { ok = false, message = why };
                                        else
                                        {
                                            var cj = ConfigData();
                                            res = new { ok = true, message = "Unlocked", running = cj.running, lineError = cj.lineError, comPorts = cj.comPorts, config = cj.config };
                                        }
                                        break;
                                    }
                                case "/api/admin-password":
                                    {
                                        string msg; bool ok = false;
                                        string why = Admin.HasPassword ? Admin.Check(ip, Field(body, "password"))
                                                   : (local ? null : "Create the admin password on the PC first.");
                                        if (why != null) msg = why;
                                        else
                                        {
                                            var pw = Field(body, "newPassword");
                                            if (string.IsNullOrEmpty(pw) || pw.Length < 4) msg = "Use at least 4 characters.";
                                            else
                                            {
                                                try { bool isNew = !Admin.HasPassword; Admin.Set(pw); ok = true; msg = isNew ? "Admin password created." : "Admin password changed."; }
                                                catch (Exception ex) { msg = ex.Message; }
                                            }
                                        }
                                        res = new { ok, message = msg };
                                        break;
                                    }
                                case "/api/config":
                                    {
                                        string msg; bool ok = false;
                                        string why = Auth(local, ip, body);
                                        if (why != null) msg = why;
                                        else { try { msg = SaveConfig(body); ok = true; } catch (Exception ex) { msg = ex.Message; } }
                                        res = new { ok, message = msg };
                                        break;
                                    }
                                case "/api/test":
                                    {
                                        string why = Auth(local, ip, body);
                                        if (why != null) res = new { ok = false, message = why };
                                        else
                                        {
                                            try { res = Reader.Test(TestConfig(body)); }
                                            catch (Exception ex) { res = new { ok = false, message = ex.Message }; }
                                        }
                                        break;
                                    }
                                case "/api/update":
                                    {
                                        string why = Auth(local, ip, body);
                                        if (why != null) { res = new { result = "error", status = why, version = Program.Version }; break; }
                                        var r = Updater.Start();
                                        res = new { result = r, status = Updater.Status, version = Program.Version };
                                        break;
                                    }
                                default: Send(st, 404, "text/plain", Encoding.UTF8.GetBytes("Not found")); continue;
                            }
                            SendJson(st, res);
                            continue;
                        }
                        if (method != "GET" && method != "HEAD") { Send(st, 405, "text/plain", Encoding.UTF8.GetBytes("Not allowed")); continue; }

                        switch (path)
                        {
                            case "/api/live": SendJson(st, LiveJson()); break;
                            case "/api/moves": SendJson(st, MovesJson(qs)); break;
                            case "/api/days": SendJson(st, DaysJson(qs)); break;
                            case "/api/trend": SendJson(st, TrendJson(qs)); break;
                            case "/api/config": SendJson(st, new { hasPassword = Admin.HasPassword, isPc = local }); break;
                            case "/api/ping": SendJson(st, new { ok = true }); break;
                            default:
                                if (path == "/" || path == "") path = "/index.html";
                                byte[] fb;
                                if (files.TryGetValue(path, out fb)) Send(st, 200, Mime(path), fb);
                                else Send(st, 404, "text/plain", Encoding.UTF8.GetBytes("Not found"));
                                break;
                        }
                    }
                }
            }
            catch { /* phone went away */ }
        }

        // ---------------- data ----------------

        static object LiveJson()
        {
            var rd = Program.Reader; var tr = Program.Tracker; var cfg = Program.Cfg;
            var lv = rd.Live;
            bool online; double? gross;
            object live;
            lock (lv)
            {
                online = lv.Online; gross = lv.Gross;
                live = new
                {
                    online = lv.Online,
                    error = lv.Error ?? "",
                    ageMs = lv.LastOk == DateTime.MinValue ? -1 : (long)(DateTime.UtcNow - lv.LastOk).TotalMilliseconds,
                    unit = lv.Unit, dp = lv.Dp,
                    display = lv.Display, gross = lv.Gross, net = lv.Net, tare = lv.Tare,
                    capacity = lv.Capacity,
                    stable = lv.Stable, zero = lv.Zero, overflow = lv.Overflow,
                    reads = lv.Reads, fails = lv.Fails
                };
            }
            var s = tr.Status();
            var today = tr.Days(DateTime.Now.Date, DateTime.Now.Date, online ? gross : null).FirstOrDefault();
            var recent = tr.Moves(DateTime.Now.Date.AddDays(-7), DateTime.Now.Date).Take(5).ToList();
            return new
            {
                bridge = Program.Version,
                demo = Program.DemoMode,
                demoReason = Program.DemoReason,
                updateStatus = Updater.Status,
                name = cfg.Name,
                density = cfg.Density,
                minMovement = cfg.Detect.MinMovement,
                connection = rd.Describe(),
                time = DateTimeOffset.Now.ToUnixTimeMilliseconds(),
                live,
                state = s.state, sofar = Math.Round(s.sofar, 3), since = s.since,
                flowPerMin = tr.FlowPerMin() is double fl ? Math.Round(fl, 1) : (double?)null,
                vessel = new { diameter = cfg.Vessel.Diameter, straight = cfg.Vessel.Straight, cone = cfg.Vessel.Cone, pumpIn = cfg.Vessel.PumpIn, pumpOut = cfg.Vessel.PumpOut, lowPct = cfg.Vessel.LowPct },
                today = today == null ? null : Day(today),
                recent
            };
        }

        static object Day(DayRow r)
        {
            return new { date = r.Date, open = R(r.Open), close = R(r.Close), @in = r.In, @out = r.Out, nIn = r.NIn, nOut = r.NOut, variance = R(r.Variance), noReadings = r.NoReadings };
        }
        static double? R(double? v) { return v.HasValue ? Math.Round(v.Value, 3) : (double?)null; }

        static bool Range(Dictionary<string, string> qs, out DateTime from, out DateTime to)
        {
            to = DateTime.Now.Date; from = to;
            string a, b;
            if (qs.TryGetValue("from", out a)) DateTime.TryParseExact(a, "yyyy-MM-dd", Inv, DateTimeStyles.None, out from);
            if (qs.TryGetValue("to", out b)) DateTime.TryParseExact(b, "yyyy-MM-dd", Inv, DateTimeStyles.None, out to);
            if (from == DateTime.MinValue) from = DateTime.Now.Date;
            if (to == DateTime.MinValue) to = from;
            if (to < from) { var t = to; to = from; from = t; }
            if ((to - from).TotalDays > 400) from = to.AddDays(-400);
            return true;
        }

        static object MovesJson(Dictionary<string, string> qs)
        {
            DateTime from, to; Range(qs, out from, out to);
            return new { from = from.ToString("yyyy-MM-dd", Inv), to = to.ToString("yyyy-MM-dd", Inv), unit = Program.Reader.Live.Unit, density = Program.Cfg.Density, moves = Program.Tracker.Moves(from, to) };
        }

        static object DaysJson(Dictionary<string, string> qs)
        {
            DateTime from, to; Range(qs, out from, out to);
            var lv = Program.Reader.Live;
            double? now = null;
            lock (lv) if (lv.Online) now = lv.Gross;
            var rows = Program.Tracker.Days(from, to, now);
            return new { from = from.ToString("yyyy-MM-dd", Inv), to = to.ToString("yyyy-MM-dd", Inv), unit = lv.Unit, density = Program.Cfg.Density, rows = rows.Select(Day).ToList() };
        }

        static object TrendJson(Dictionary<string, string> qs)
        {
            DateTime d = DateTime.Now.Date; string a;
            if (qs.TryGetValue("date", out a)) DateTime.TryParseExact(a, "yyyy-MM-dd", Inv, DateTimeStyles.None, out d);
            if (d == DateTime.MinValue) d = DateTime.Now.Date;
            var t = Program.Tracker.Trend(d);
            return new { date = d.ToString("yyyy-MM-dd", Inv), unit = Program.Reader.Live.Unit, points = t.Select(p => new[] { p.min, Math.Round(p.w, 2) }).ToList() };
        }

        static object Note(string body)
        {
            try
            {
                using (var doc = JsonDocument.Parse(body))
                {
                    long id = doc.RootElement.GetProperty("id").GetInt64();
                    string note = doc.RootElement.TryGetProperty("note", out var n) && n.ValueKind == JsonValueKind.String ? n.GetString() : "";
                    bool ok = Program.Tracker.SetNote(id, note);
                    return new { ok, message = ok ? "Saved" : "Movement not found" };
                }
            }
            catch { return new { ok = false, message = "Bad request" }; }
        }

        // ---------------- settings ----------------

        /// <summary>null when allowed, otherwise why not. With a password set it is always needed, on the PC too.</summary>
        static string Auth(bool local, string ip, string body)
        {
            if (Admin.HasPassword) return Admin.Check(ip, Field(body, "password"));
            return local ? null : "No admin password yet – create it in Settings on the PC first.";
        }

        class ConfigData_
        {
            public string running; public string lineError; public string[] comPorts; public object config;
        }

        static ConfigData_ ConfigData()
        {
            var c = Program.SavedConfig() ?? new BridgeConfig { Type = "demo", Host = "" };
            var lv = Program.Reader?.Live;
            string err = "";
            if (lv != null) lock (lv) err = lv.Online || Program.DemoMode ? "" : lv.Error;
            return new ConfigData_
            {
                running = Program.Reader?.Describe() + (Program.DemoMode ? " – " + Program.DemoReason : ""),
                lineError = err,
                comPorts = Program.ComPorts(),
                config = new
                {
                    name = c.Name, type = c.Type, host = c.Host, port = c.Port, unitId = c.UnitId,
                    comPort = c.ComPort, baud = c.Baud, parity = c.Parity, dataBits = c.DataBits, stopBits = c.StopBits,
                    wordSwap = c.WordSwap, density = c.Density,
                    detect = new { minMovement = c.Detect.MinMovement, restBand = c.Detect.RestBand, settleSeconds = c.Detect.SettleSeconds },
                    vessel = new { diameter = c.Vessel.Diameter, straight = c.Vessel.Straight, cone = c.Vessel.Cone, pumpIn = c.Vessel.PumpIn, pumpOut = c.Vessel.PumpOut, lowPct = c.Vessel.LowPct }
                }
            };
        }

        class ConfigIn
        {
            public string Name { get; set; }
            public string Type { get; set; }
            public string Host { get; set; }
            public int Port { get; set; }
            public int UnitId { get; set; }
            public string ComPort { get; set; }
            public int Baud { get; set; }
            public string Parity { get; set; }
            public int DataBits { get; set; }
            public int StopBits { get; set; }
            public bool WordSwap { get; set; }
            public double Density { get; set; }
            public Detect Detect { get; set; }
            public Vessel Vessel { get; set; }
        }

        /// <summary>Connection settings from the screen, checked, without saving anything.</summary>
        static BridgeConfig TestConfig(string body)
        {
            var i = JsonSerializer.Deserialize<ConfigIn>(body, J) ?? throw new Exception("Nothing to test");
            var type = (i.Type ?? "modbus-tcp").ToLowerInvariant();
            if (type == "demo") throw new Exception("Choose Ethernet first");
            IPAddress ipa;
            if (type != "serial" && (string.IsNullOrWhiteSpace(i.Host) || !IPAddress.TryParse(i.Host.Trim(), out ipa))) throw new Exception("Type the IP address like 192.168.1.60");
            return new BridgeConfig
            {
                Type = type, Host = (i.Host ?? "").Trim(), Port = i.Port > 0 ? i.Port : 502, UnitId = i.UnitId > 0 ? i.UnitId : 1,
                ComPort = i.ComPort, Baud = i.Baud > 0 ? i.Baud : 38400, Parity = string.IsNullOrEmpty(i.Parity) ? "Even" : i.Parity,
                DataBits = i.DataBits > 0 ? i.DataBits : 8, StopBits = i.StopBits > 0 ? i.StopBits : 1,
                TimeoutMs = type == "serial" ? 400 : 1500, WordSwap = i.WordSwap
            };
        }

        static string SaveConfig(string body)
        {
            var i = JsonSerializer.Deserialize<ConfigIn>(body, J) ?? throw new Exception("Nothing to save");
            var type = (i.Type ?? "modbus-tcp").ToLowerInvariant();
            if (type != "serial" && type != "tcp-rtu" && type != "modbus-tcp" && type != "demo") throw new Exception("Unknown connection type");
            if (type == "modbus-tcp" || type == "tcp-rtu")
            {
                IPAddress ipa;
                if (string.IsNullOrWhiteSpace(i.Host) || !IPAddress.TryParse(i.Host.Trim(), out ipa)) throw new Exception("Enter the indicator's IP address, e.g. 192.168.0.100");
                if (i.Port < 1 || i.Port > 65535) throw new Exception("Port must be 1 to 65535 (normally 502)");
            }
            if (type == "serial" && string.IsNullOrWhiteSpace(i.ComPort)) throw new Exception("Choose a COM port");
            if (i.UnitId < 0 || i.UnitId > 247) throw new Exception("Address / unit ID must be 0 to 247 (normally 1)");
            if (i.Density < 0 || i.Density > 2) throw new Exception("Density must be between 0 and 2 kg/L (diesel is about 0.835)");

            var old = Program.SavedConfig() ?? new BridgeConfig();
            var cfg = new BridgeConfig
            {
                HttpPort = old.HttpPort > 0 ? old.HttpPort : 8091,
                Name = string.IsNullOrWhiteSpace(i.Name) ? "DS3" : i.Name.Trim().ToUpperInvariant(),
                Type = type,
                Host = (i.Host ?? old.Host ?? "").Trim(),
                Port = i.Port > 0 ? i.Port : 502,
                UnitId = i.UnitId,
                ComPort = i.ComPort ?? old.ComPort,
                Baud = i.Baud > 0 ? i.Baud : 38400,
                Parity = string.IsNullOrEmpty(i.Parity) ? "Even" : i.Parity,
                DataBits = i.DataBits > 0 ? i.DataBits : 8,
                StopBits = i.StopBits > 0 ? i.StopBits : 1,
                TimeoutMs = type == "serial" ? 400 : 1000,
                WordSwap = i.WordSwap,
                Density = i.Density,
                Detect = i.Detect ?? old.Detect ?? new Detect(),
                Vessel = i.Vessel ?? old.Vessel ?? new Vessel()
            };
            cfg.Vessel.Clamp();
            if (cfg.Name.Length > 16) cfg.Name = cfg.Name.Substring(0, 16);
            cfg.Detect.Clamp();
            cfg.Save(Program.ConfigPath);
            return "Saved. " + Program.Reload(false) + ".";
        }

        // ---------------- http plumbing ----------------

        static Dictionary<string, string> ParseQuery(string q)
        {
            var d = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var part in (q ?? "").Split('&'))
            {
                if (part == "") continue;
                int e = part.IndexOf('=');
                if (e < 0) d[Uri.UnescapeDataString(part)] = "";
                else d[Uri.UnescapeDataString(part.Substring(0, e))] = Uri.UnescapeDataString(part.Substring(e + 1).Replace('+', ' '));
            }
            return d;
        }

        static string Field(string body, string name)
        {
            try
            {
                using (var doc = JsonDocument.Parse(body))
                    return doc.RootElement.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : "";
            }
            catch { return ""; }
        }

        static string ReadBody(NetworkStream st, string head)
        {
            int len = 0;
            foreach (var line in head.Split(new[] { "\r\n" }, StringSplitOptions.None))
                if (line.StartsWith("Content-Length:", StringComparison.OrdinalIgnoreCase)) int.TryParse(line.Substring(15).Trim(), out len);
            len = Math.Max(0, Math.Min(len, 8192));
            var buf = new byte[len]; int got = 0;
            while (got < len) { int r = st.Read(buf, got, len - got); if (r <= 0) break; got += r; }
            return Encoding.UTF8.GetString(buf, 0, got);
        }

        static string ReadHead(NetworkStream st)
        {
            var sb = new StringBuilder();
            var b = new byte[1];
            while (sb.Length < 16384)
            {
                int r = st.Read(b, 0, 1);
                if (r <= 0) return null;
                sb.Append((char)b[0]);
                if (sb.Length >= 4 && sb[sb.Length - 1] == '\n' && sb[sb.Length - 2] == '\r' && sb[sb.Length - 3] == '\n' && sb[sb.Length - 4] == '\r')
                    return sb.ToString();
            }
            return null;
        }

        static void SendJson(NetworkStream st, object o)
        {
            Send(st, 200, "application/json", JsonSerializer.SerializeToUtf8Bytes(o, J));
        }

        static void Send(NetworkStream st, int code, string type, byte[] body)
        {
            string reason = code == 200 ? "OK" : code == 204 ? "No Content" : code == 404 ? "Not Found" : code == 400 ? "Bad Request" : "Error";
            var h = "HTTP/1.1 " + code + " " + reason + "\r\n" +
                    "Content-Type: " + type + "\r\n" +
                    "Content-Length: " + body.Length + "\r\n" +
                    "Cache-Control: no-store\r\n" +
                    "Access-Control-Allow-Origin: *\r\n" +
                    "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                    "Access-Control-Allow-Headers: *\r\n" +
                    "Access-Control-Allow-Private-Network: true\r\n" +
                    "Connection: keep-alive\r\n\r\n";
            var hb = Encoding.ASCII.GetBytes(h);
            st.Write(hb, 0, hb.Length);
            if (body.Length > 0) st.Write(body, 0, body.Length);
            st.Flush();
        }

        static string Mime(string p)
        {
            p = p.ToLowerInvariant();
            if (p.EndsWith(".html")) return "text/html; charset=utf-8";
            if (p.EndsWith(".js")) return "application/javascript; charset=utf-8";
            if (p.EndsWith(".css")) return "text/css; charset=utf-8";
            if (p.EndsWith(".json")) return "application/json";
            if (p.EndsWith(".png")) return "image/png";
            if (p.EndsWith(".svg")) return "image/svg+xml";
            return "application/octet-stream";
        }
    }
}
