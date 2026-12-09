namespace DS3Bridge
{
    /// <summary>Latest reading from the indicator. Weights already have the decimal point applied.</summary>
    public class LiveState
    {
        public bool Online;
        public string Error = "";
        public DateTime LastOk = DateTime.MinValue;
        public double? Display, Gross, Net, Tare;
        public string Unit = "kg";
        public int Dp;
        public double Capacity;
        public bool Stable, Zero, Overflow;
        public long Reads, Fails;
    }

    /// <summary>
    /// Reads the weighing indicator a few times a second. Read only: function 03 (read holding registers) only,
    /// nothing is ever written to the indicator.
    /// Registers (0-based): 0-1 displayed weight, 2 status bits, 10-11 gross, 12-13 net, 14-15 tare (32-bit signed),
    /// 100-101 unit, 102-103 decimal point, 106-107 capacity.
    /// </summary>
    public class Reader
    {
        readonly BridgeConfig cfg;
        readonly Tracker tracker;
        public readonly LiveState Live = new LiveState();
        IModbus bus;
        Thread thread;
        volatile bool running;
        DateTime nextConf = DateTime.MinValue;
        public string LineError = "";
        readonly bool demo;

        public Reader(BridgeConfig cfg, Tracker tracker, bool demo)
        {
            this.cfg = cfg; this.tracker = tracker; this.demo = demo;
        }

        public string Describe()
        {
            if (demo) return "Demo (simulated)";
            switch ((cfg.Type ?? "").ToLowerInvariant())
            {
                case "tcp-rtu": return $"RS485 gateway (RTU over TCP), address {cfg.UnitId}";
                case "serial": return $"{cfg.ComPort} {cfg.Baud} {cfg.DataBits}{((cfg.Parity ?? "") + "N").Substring(0, 1).ToUpperInvariant()}{cfg.StopBits}, address {cfg.UnitId}";
                default: return "Ethernet (Modbus TCP)";
            }
        }

        public void Start()
        {
            running = true;
            thread = new Thread(Run) { IsBackground = true, Name = "reader" };
            thread.Start();
        }
        public void Stop() { running = false; }
        public void Join(int ms) { try { thread?.Join(ms); } catch { } }

        IModbus MakeBus()
        {
            switch ((cfg.Type ?? "").ToLowerInvariant())
            {
                case "tcp-rtu": return new RtuTcp(cfg);
                case "serial": return new RtuSerial(cfg);
                default: return new ModbusTcp(cfg);
            }
        }

        void Run()
        {
            while (running)
            {
                if (demo) { DemoTick(); Thread.Sleep(250); continue; }
                try
                {
                    if (bus == null) bus = MakeBus();
                    if (!bus.IsOpen) bus.Open();
                    LineError = "";
                }
                catch (Exception e)
                {
                    LineError = "Cannot connect to the scale";
                    Fail("Cannot connect to the scale – check the network cable and the scale's IP address in Settings");
                    try { bus?.Dispose(); } catch { }
                    bus = null;
                    Sleep(3000);
                    continue;
                }
                try
                {
                    Poll();
                }
                catch (Exception e)
                {
                    Fail(e.Message);
                    if (!(e is ModbusException || e is FrameException))
                    {
                        // socket dropped / cable out: reconnect
                        try { bus.Dispose(); } catch { }
                        bus = null;
                        Sleep(1000);
                    }
                }
                Sleep(250);
            }
            try { bus?.Dispose(); } catch { }
            tracker.Flush();
        }

        void Sleep(int ms) { for (int i = 0; i < ms / 50 && running; i++) Thread.Sleep(50); }

        int I32(ushort[] r, int i)
        {
            uint hi = r[i], lo = r[i + 1];
            if (cfg.WordSwap) { var t = hi; hi = lo; lo = t; }
            return unchecked((int)((hi << 16) | lo));
        }

        static readonly string[] Units = { "t", "kg", "g", "lb" };

        void Poll()
        {
            byte a = (byte)cfg.UnitId;
            if (DateTime.UtcNow >= nextConf)
            {
                try
                {
                    var c = bus.ReadHolding(a, 100, 8);
                    int u = I32(c, 0), dp = I32(c, 2), cap = I32(c, 6);
                    lock (Live)
                    {
                        Live.Unit = u >= 0 && u < Units.Length ? Units[u] : "kg";
                        Live.Dp = Math.Max(0, Math.Min(dp, 4));
                        Live.Capacity = cap > 0 ? cap : 0;
                    }
                    nextConf = DateTime.UtcNow.AddSeconds(30);
                }
                catch (ModbusException) { nextConf = DateTime.UtcNow.AddMinutes(5); }
            }

            var r = bus.ReadHolding(a, 0, 16);
            double f;
            lock (Live)
            {
                f = Math.Pow(10, Live.Dp);
                int status = r[2];
                Live.Display = I32(r, 0) / f;
                Live.Gross = I32(r, 10) / f;
                Live.Net = I32(r, 12) / f;
                Live.Tare = I32(r, 14) / f;
                Live.Stable = (status & 1) != 0;
                Live.Zero = (status & 2) != 0;
                Live.Overflow = (status & 8) != 0;
                Live.Online = true; Live.Error = ""; Live.LastOk = DateTime.UtcNow; Live.Reads++;
            }
            // Movements are tracked on the gross weight (taring on the indicator doesn't change it).
            if (Live.Overflow) tracker.Gap();
            else tracker.Sample(DateTime.Now, Live.Gross.Value, Live.Unit);
        }

        void Fail(string err)
        {
            lock (Live)
            {
                Live.Fails++;
                Live.Error = err;
                if ((DateTime.UtcNow - Live.LastOk).TotalSeconds > 3) Live.Online = false;
            }
            tracker.Gap();
        }

        /// <summary>One-off read with settings that are not saved yet (the Test button). Read only.</summary>
        public static object Test(BridgeConfig c)
        {
            if (string.Equals(c.Type, "serial", StringComparison.OrdinalIgnoreCase)
                && Program.Reader != null && !Program.DemoMode && string.Equals(Program.Cfg.ComPort, c.ComPort, StringComparison.OrdinalIgnoreCase))
                return new { ok = false, message = c.ComPort + " is in use by the running connection – just press Save." };
            var r = new Reader(c, null, false);
            IModbus bus = null;
            try
            {
                bus = r.MakeBus();
                try { bus.Open(); }
                catch (Exception e) { return new { ok = false, message = "No answer from " + (c.Type == "serial" ? c.ComPort : c.Host + ":" + c.Port) + ". Check the IP address, the network cable and that N4.1 on the indicator is Mb-TCP. (" + (e.InnerException ?? e).Message + ")" }; }
                string u = "kg"; int dp = 0;
                try
                {
                    var conf = bus.ReadHolding((byte)c.UnitId, 100, 4);
                    int ui = r.I32(conf, 0); dp = Math.Max(0, Math.Min(r.I32(conf, 2), 4));
                    u = ui >= 0 && ui < Units.Length ? Units[ui] : "kg";
                }
                catch (ModbusException) { }
                var w = bus.ReadHolding((byte)c.UnitId, 0, 16);
                double g = r.I32(w, 10) / Math.Pow(10, dp);
                return new { ok = true, message = "Connected – the scale reads " + g.ToString("N" + dp, System.Globalization.CultureInfo.InvariantCulture) + " " + u + " gross. Press Save & connect.", gross = g, unit = u };
            }
            catch (Exception e) when (e is TimeoutException || e is IOException) { return new { ok = false, message = "Connected to the address, but the indicator did not answer. Check N4.1 = Mb-TCP and the unit ID (normally 1)." }; }
            catch (ModbusException e) { return new { ok = false, message = "The indicator answered with an error: " + e.Message }; }
            catch (Exception e) { return new { ok = false, message = (e.InnerException ?? e).Message }; }
            finally { try { bus?.Dispose(); } catch { } }
        }

        // ---------------- demo ----------------
        readonly Random rnd = new Random();
        double simW = -1, simRate;
        DateTime simUntil = DateTime.MinValue;

        void DemoTick()
        {
            var now = DateTime.Now;
            if (simW < 0) { simW = tracker.SavedBaseline ?? 12000; simUntil = now.AddSeconds(40); }
            if (now >= simUntil)
            {
                if (simRate != 0) { simRate = 0; simUntil = now.AddSeconds(60 + rnd.Next(120)); }
                else
                {
                    // start pumping: mostly draw-offs, sometimes a delivery
                    bool fill = simW < 4000 || (simW < 15000 && rnd.NextDouble() < 0.3);
                    simRate = fill ? 4.8 + rnd.NextDouble() * 0.25 : -(3.15 + rnd.NextDouble() * 0.2);   // ≈ 360 / 240 L/min of fuel
                    simUntil = now.AddSeconds(fill ? 120 + rnd.Next(240) : 40 + rnd.Next(120));
                }
            }
            simW += simRate * 0.25 + (rnd.NextDouble() - 0.5) * 1.2;
            simW = Math.Max(0, Math.Min(22500, simW));
            double g = Math.Round(simW, 1);
            lock (Live)
            {
                Live.Unit = "kg"; Live.Dp = 1; Live.Capacity = 30000;
                if (simW >= 22500 && simRate > 0) simUntil = now;
                Live.Gross = g; Live.Tare = 0; Live.Net = g; Live.Display = g;
                Live.Stable = simRate == 0; Live.Zero = g == 0; Live.Overflow = false;
                Live.Online = true; Live.Error = ""; Live.LastOk = DateTime.UtcNow; Live.Reads++;
            }
            tracker.Sample(now, g, "kg");
        }
    }
}
