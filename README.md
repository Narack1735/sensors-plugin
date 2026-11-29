# lm-sensors Monitor for OpenDeck

An OpenDeck plugin that shows live hardware sensor readings from **lm-sensors**
(temperatures, fan speeds, voltages, power, current) on your Stream Deck keys
and Stream Deck+ dials.

![preview](preview.png)
![NVIDIA preview](preview-nvidia.png)
![CPU and RAM preview](preview-system.png)

## Features
- **Three key styles**: gauge, scrolling graph, bar. Press the key to cycle through them.
- **Every sensor `sensors` reports**, grouped by chip in the settings panel, with the current value shown next to each.
- **Colour-coded thresholds**: the key turns amber at *warn* and red at *crit*. By default these come from the
  chip's own `*_max` / `*_crit` limits; you can set your own.
- **Auto-scaling** per sensor type, or a fixed min/max you choose.
- °C / °F, custom label, custom colour, update rate (0.25–5 s), graph length.
- **Stream Deck+ dials**: a wide graph on the touch strip. Turn the dial to step through sensors; press it to toggle °C/°F.
- One `sensors -j` call per tick, shared by all keys. Polling stops when no keys are visible.
- Falls back to reading `/sys/class/hwmon` directly if the `sensors` binary is missing.
- **CPU Load** (%, all cores) from `/proc/stat`. lm-sensors only covers hardware sensors, so load is read
  from the kernel. It is averaged over the time since the previous update, so it follows the update rate.
- **RAM Used** (GiB, scaled to installed RAM), **RAM Usage** (%), and **Swap Used** if you have swap, from
  `/proc/meminfo`. "Used" means total minus available, the same figure `free` and GNOME System Monitor show.
- **NVIDIA GPUs** (proprietary driver) through `nvidia-smi`: GPU temperature, fan %, power draw
  (scaled to the card's power limit), GPU and memory-controller load, VRAM used, core and memory clocks.
  These show up in the sensor list under `nvidia-gpu0`, `nvidia-gpu1`, ….
- No npm dependencies and no build step.

## Requirements
- OpenDeck (native package or Flatpak)
- **Node.js 22+** installed natively. OpenDeck runs `.js` plugins with the system `node`.
  Node 22 is needed for the built-in `WebSocket` client.
- `lm-sensors` (`sudo apt install lm-sensors` / `sudo dnf install lm_sensors` / `sudo pacman -S lm_sensors`).
  Run `sudo sensors-detect` once so all your chips are found.

### Why NVIDIA needs its own source
The proprietary NVIDIA driver does not report to the kernel's hwmon interface, so `sensors` never lists the card.
The plugin calls `nvidia-smi --query-gpu=… --format=csv` (installed with the driver) on every update.
If `nvidia-smi` is missing it logs once and checks again every 60 s. AMD and Intel GPUs already appear via lm-sensors.
GeForce cards don't report hotspot or VRAM-junction temperatures through `nvidia-smi`, so only the core temperature is shown.

## Check your system
`/proc/stat` and `/proc/meminfo` are world-readable (mode 0444) on every Linux kernel, including Ubuntu 26.04,
so the plugin needs no extra permissions, groups or sudo. To see exactly what the plugin can read on your machine:
```bash
node ~/.config/opendeck/plugins/local.lmsensors.sdPlugin/plugin.js --check
```
It prints the Node.js version, whether `/proc` is readable, and every reading from every source.

**Ubuntu 26.04:** the stock packages work (`sudo apt install nodejs lm-sensors`). The archive ships Node.js 22.
If you install Node with **nvm** instead, OpenDeck may not find it when started from the app menu: nvm only adds
`node` to `PATH` inside terminal shells. Use the apt package, or link it: `sudo ln -s "$(which node)" /usr/local/bin/node`.

## Install
```bash
./install.sh
```
Then restart OpenDeck. **lm-sensors Monitor → Sensor** appears under the *System Sensors* category.
Drag it onto a key and choose a sensor in the panel. The first key starts on your CPU temperature.

Manual install: copy `local.lmsensors.sdPlugin/` into `~/.config/opendeck/plugins/`
(Flatpak: `~/.var/app/me.amankhanna.opendeck/config/opendeck/plugins/`).

## Troubleshooting
- Plugin log: `~/.local/share/opendeck/logs/plugins/local.lmsensors.sdPlugin.log`
- Run `sensors -j` yourself. If it prints nothing useful, the plugin has nothing to show either.
- Sensor names and labels come from `sensors`, so renames in `/etc/sensors.d/*.conf` show up here.

## Layout
```
local.lmsensors.sdPlugin/
  manifest.json       action definition (Keypad + Encoder)
  plugin.js           WebSocket client, polling loop, event handling
  lib/sensors.js      `sensors -j` parser + /sys/class/hwmon fallback, merges all sources
  lib/nvidia.js       nvidia-smi reader for NVIDIA GPUs
  lib/system.js       CPU load (/proc/stat), RAM and swap (/proc/meminfo)
  lib/render.js       SVG gauge / graph / bar / dial renderers
  pi/sensor.html      property inspector (settings panel)
  icons/              plugin + action icons
```

## Development
Run against a mock server, or watch the log while OpenDeck runs it.
To test without real hardware, put a fake `sensors` script that prints JSON first on `PATH`,
or point `LMSENSORS_BIN` at it (`NVIDIA_SMI_BIN` does the same for `nvidia-smi`).
Change the plugin ID by renaming the folder and replacing `local.lmsensors` in `manifest.json` and `plugin.js`.
