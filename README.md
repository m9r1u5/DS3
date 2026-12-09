# DS3

Live weight of the DS3 fuel vessel on your phone, with every movement of fuel in and out recorded so the fuel can be reconciled by **day, week and month**.

**Read only.** Nothing is ever written to the weighing indicator – no zero, no tare, no calibration, no settings.

## What it does

* **Live** – the weight as on the indicator (red display) with STAB / ZERO / NET / IN / OUT lights, and a drawing of the DS3 vessel filled to the live level: % full, litres, room left and level in metres. While fuel moves the inlet (green) or outlet (orange) pipe animates, with the flow in L/min against the pump's rating and the time to full / empty; a flow well below the pump's rating warns to check the pump or filter. Below the low level (15 %) the fuel turns red. Today's opening, in, out, now and variance, a graph of today's weight and the last movements.
* **Movements** – every fill and draw-off: start and end time, weight before and after, change in kg and litres. Tap one to add a note (delivery note number, vehicle, who drew it). Filter In / Out, pick any dates, export to Excel (CSV) or Print / PDF.
* **Reconcile** – Day, Week (Mon–Sun) or Month:

  | | |
  |---|---|
  | Opening | weight at the start of the period |
  | + In | all fuel pumped in (number of movements) |
  | − Out | all fuel pumped out |
  | = Expected closing | opening + in − out |
  | Actual closing | weight at the end (live weight for today) |
  | **Variance** | actual − expected |

  Week and month show a day-by-day table. Export to Excel, Print / PDF, or share as a message.

### How a movement is recognised

The PC program watches the **gross weight** (taring on the indicator does not affect it).

1. While nothing is happening the weight stays inside the *steady band* (default 5 kg).
2. When it moves outside the band a movement starts.
3. When it has stayed inside the band again for the *steady time* (default 30 s) the movement ends. The change is recorded as **IN** or **OUT** if it is at least the *smallest movement* (default 20 kg).

Smaller changes (temperature, someone leaning on the vessel) are not listed but do show in the variance. If the program was off while fuel was moved, it records the change the next time it starts, marked "while the PC program was off".

The vessel size (DS3: 2.5 m diameter, 5.21 m straight side, 1 m cone = 27 210 L), pump rates (in 360 L/min, out 240 L/min) and low level are in ⚙ Settings → **Vessel and pumps**. These three numbers and the fuel density (kg per litre, diesel ≈ 0.835) are set in ⚙ **Settings → Movement tracking**.

## How it fits together

```
 DS3 indicator ──Ethernet──► network switch ──► Work PC: DS3Bridge.exe ──Wi-Fi──► Phones: DS3 app
                                                 (records every movement)
```

The PC program reads the indicator 4 times a second, records the movements and the weight every minute, and serves the phones. **Movements are only recorded while DS3Bridge.exe is running**, so put it in the PC's start-up folder.

## 1. Indicator network settings (once)

On the indicator: **Communication parameters → N4 (network port)**

| Item | Set to |
|---|---|
| N4.1 Communication mode | **Mb-TCP** (Modbus TCP) |
| N4.2 Double word mode | AB-CD (factory) |
| N4.4 Port | 502 |
| N4.5 – N4.8 IP address | a free address on the work network, e.g. 192.168.1.60 (N4.5 = 192, N4.6 = 168, N4.7 = 1, N4.8 = 60) |

Power the indicator off and on after changing the IP address. The green light on the network socket shows the cable is good.
If you can't reach the indicator on the network, an RS485 port (N1 or N2, Modbus-RTU) also works with a USB-to-RS485 converter on the PC.

## 2. PC program

1. Download **DS3Bridge.exe** from the [latest release](../../releases/latest) into a folder, e.g. `C:\DS3`.
2. Double-click it. With nothing set up it runs in **demo mode** (made-up weights and 60 days of made-up history) and opens the screen in your browser.
3. In the browser open ⚙ **Settings**. The first time it asks you to **create an admin password** – from then on Settings always asks for it, on the PC and on every phone.
4. Type the scale's IP address in **Scale IP address**, press **Test** (shows the weight if it can reach the scale), then **Save & connect**. It starts reading straight away.
5. When Windows Firewall asks, tick **Private networks** and **Allow**, otherwise phones can't connect.
6. The DS3 window shows the address for the phones, e.g. `http://192.168.1.20:8091`.
7. Put a shortcut to DS3Bridge.exe in `shell:startup` so it starts with the PC.

Everything is kept next to the exe: `ds3.json` (settings) and the `data` folder (movements, notes, minute readings). Back up the `data` folder now and then. Demo history is kept separately in `data-demo` and never mixes with the real records.

**Admin password:** one password, kept on the PC (stored hashed in `admin.json`), protects Settings everywhere. It can only be created on the PC; change it under Settings → Change admin password. 5 wrong tries locks that device out for 5 minutes. Forgot it? Close DS3Bridge.exe, delete `admin.json` next to the exe and start it again – you'll be asked to create a new one. A phone can always change its own PC address (before the password is needed) – nothing else.

**Update** in Settings (or pressing U in the DS3 window) downloads the newest version and restarts by itself – your settings and records are kept.

## 3. Phones

* **Android:** install **DS3.apk** from the [latest release](../../releases/latest). Open ⚙ Settings, type the PC address (e.g. `192.168.1.20:8091`), **Test connection**, **Save**. After that, ⚙ Settings asks for the admin password.
* **iPhone:** in Safari open the PC address, then Share → **Add to Home Screen**.
* **Demo mode** in Settings shows made-up data without a PC.
* **Update** in Settings downloads the newest APK.

The phone must be on the work network (Wi-Fi). Viewing from mobile data is a later step.

## Building

Every push to `main` runs `.github/workflows/build.yml`, which builds `DS3.apk` and `DS3Bridge.exe` and publishes them as a new release `1.0.<build number>`.

```
app/        phone app (HTML/JS) + Capacitor config for the APK
bridge/     DS3Bridge (C#, .NET 8) – Modbus TCP / RTU reader, movement tracker, web server
```

### Registers read (function 03 only)

| Register | Meaning |
|---|---|
| 0–1 | displayed weight (32-bit signed) |
| 2 | status: bit0 stable, bit1 zero, bit2 negative, bit3 overflow |
| 10–11 / 12–13 / 14–15 | gross / net / tare (32-bit signed) |
| 100–101, 102–103, 106–107 | unit (0 t, 1 kg, 2 g, 3 lb), decimal point, capacity |
