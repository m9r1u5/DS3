using System.Text.Json;
using System.Text.Json.Serialization;

namespace DS3Bridge
{
    /// <summary>Everything saved in ds3.json next to DS3Bridge.exe.</summary>
    public class BridgeConfig
    {
        public int HttpPort { get; set; } = 8091;

        /// <summary>Name shown at the top of the screen.</summary>
        public string Name { get; set; } = "DS3";

        /// <summary>serial | tcp-rtu | modbus-tcp | demo</summary>
        public string Type { get; set; } = "modbus-tcp";
        public string Host { get; set; } = "192.168.0.100";
        public int Port { get; set; } = 502;
        public int UnitId { get; set; } = 1;

        public string ComPort { get; set; } = "COM3";
        public int Baud { get; set; } = 38400;
        public string Parity { get; set; } = "Even";
        public int DataBits { get; set; } = 8;
        public int StopBits { get; set; } = 1;

        public int TimeoutMs { get; set; } = 1000;
        /// <summary>Indicator setting N4.2 / N1.5: false = AB-CD (factory), true = CD-AB.</summary>
        public bool WordSwap { get; set; } = false;

        public Detect Detect { get; set; } = new Detect();

        /// <summary>Vessel size and pumps, for the tank picture, % full and time to full / empty.</summary>
        public Vessel Vessel { get; set; } = new Vessel();

        /// <summary>Fuel density in kg per litre, used to show litres next to kg. 0 = don't show litres.</summary>
        public double Density { get; set; } = 0.835;

        static readonly JsonSerializerOptions Opts = new JsonSerializerOptions
        {
            PropertyNameCaseInsensitive = true,
            WriteIndented = true,
            PropertyNamingPolicy = JsonNamingPolicy.CamelCase,
            ReadCommentHandling = JsonCommentHandling.Skip,
            AllowTrailingCommas = true,
            DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
        };

        public static BridgeConfig Load(string path)
        {
            var cfg = JsonSerializer.Deserialize<BridgeConfig>(File.ReadAllText(path), Opts) ?? new BridgeConfig();
            if (cfg.Detect == null) cfg.Detect = new Detect();
            cfg.Detect.Clamp();
            if (cfg.Vessel == null) cfg.Vessel = new Vessel();
            cfg.Vessel.Clamp();
            if (string.IsNullOrWhiteSpace(cfg.Name)) cfg.Name = "DS3";
            return cfg;
        }

        public void Save(string path) { File.WriteAllText(path, JsonSerializer.Serialize(this, Opts)); }

        public static string ToJson(object o) { return JsonSerializer.Serialize(o, Opts); }
        public static T FromJson<T>(string s) { return JsonSerializer.Deserialize<T>(s, Opts); }
    }

    /// <summary>How a fuel movement is recognised. Weights are in the indicator's unit (normally kg).</summary>
    public class Detect
    {
        /// <summary>A change smaller than this is not a movement (it shows up as variance instead).</summary>
        public double MinMovement { get; set; } = 20;
        /// <summary>The weight must stay within this band to count as "at rest".</summary>
        public double RestBand { get; set; } = 5;
        /// <summary>Seconds the weight must stay within the rest band before a movement is closed.</summary>
        public int SettleSeconds { get; set; } = 30;

        public void Clamp()
        {
            if (MinMovement < 1) MinMovement = 1;
            if (RestBand < 0.1) RestBand = 0.1;
            if (RestBand > MinMovement) RestBand = MinMovement;
            if (SettleSeconds < 5) SettleSeconds = 5;
            if (SettleSeconds > 600) SettleSeconds = 600;
        }
    }

    /// <summary>Upright tank with a cone bottom. Defaults are DS3 as measured on site.</summary>
    public class Vessel
    {
        public double Diameter { get; set; } = 2.5;      // m
        public double Straight { get; set; } = 5.21;     // m, straight side without the cone
        public double Cone { get; set; } = 1.0;          // m, cone height
        public double PumpIn { get; set; } = 360;        // L/min (Uniflo)
        public double PumpOut { get; set; } = 240;       // L/min (2" Viking)
        public double LowPct { get; set; } = 15;         // % full that counts as low

        public void Clamp()
        {
            if (Diameter < 0.2 || Diameter > 30) Diameter = 2.5;
            if (Straight < 0 || Straight > 40) Straight = 5.21;
            if (Cone < 0 || Cone > 20) Cone = 1.0;
            if (Straight + Cone < 0.2) { Straight = 5.21; Cone = 1.0; }
            if (PumpIn < 0 || PumpIn > 100000) PumpIn = 360;
            if (PumpOut < 0 || PumpOut > 100000) PumpOut = 240;
            if (LowPct < 0 || LowPct > 90) LowPct = 15;
        }
    }
}
