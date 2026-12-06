# RoadSobriety

https://duneshell.github.io/RoadSobriety/

Free, open-source settings tool for DrunkDeer magnetic-switch keyboards
(A75, G65, G60, G75, X60 and related models; see the list below), whose
official web configurator is no longer available. Independent project, not
affiliated with, endorsed by or sponsored by DrunkDeer. Written from scratch.
Free software under the GNU General Public License, version 3 or later.

No installation, no account, no internet connection, no dependencies.

## How to use

**Windows, macOS, ChromeOS**

1. Plug the keyboard in with its USB cable.
2. Open the hosted page (https://duneshell.github.io/RoadSobriety/), or download this project and open
   `roadsobriety.html`, in Chrome or Edge.
3. Press **Connect keyboard**, pick the keyboard in the list, press Connect.

Firefox and Safari cannot talk to USB keyboards, so they will not work.
Phones and tablets cannot either.

**Linux**

1. Plug the keyboard in with its USB cable.
2. Open a terminal in this folder and run `sudo python3 roadsobriety.py`.
3. The page opens in your browser. Close the terminal when you are done.

The helper needs `sudo` because Linux only lets the administrator talk to the
keyboard directly. Access ends when the helper is closed, and nothing is
installed. Any browser works on Linux, including Firefox.

## What it does

- Actuation point per key
- Rapid trigger per key (press and release sensitivity), turbo mode
- Lighting effects, brightness, speed, color, and per-key colors
- Key remapping on the normal, Fn and Fn2 layers
- Key pairs: last-key-wins and dual-trigger (most models, depending on
  firmware version)
- Live view of how far each key is pressed
- Save and load all settings as a file
- Newer models (A75 Ultra, A75 Master, X60): read settings back from the
  keyboard, on-board profile slots, rapid trigger tuning presets
- Knob actions (A75 Ultra, A75 Master) and light strip (X60)

## Supported keyboards and how well they are tested

| Keyboard | Status |
|---|---|
| G65 ANSI, firmware 18 (the vendor updater shows 0.12) | Tested on a real keyboard |
| A75, A75 Pro, A75 ISO (UK, FR, DE), G75, G75 JP, G65 Lite, G65 M1/M2/M3, G60, G60 M1/M2/M3 | Not yet tested on a real keyboard |
| A75 Ultra, A75 Master, X60 | Not yet tested on a real keyboard |
| G65 ISO, G60 ISO | Not supported: the original configurator had no data for them |

"Not yet tested" means every command was checked byte for byte against the
original configurator's own output, and the page was run against a simulated
keyboard of that model, but nobody has confirmed it on the real hardware.
If you own one, please try it and report back (see below).

## Good to know

- **Use at your own risk.** This is an unofficial tool.
- **If a setting goes wrong,** most models restore their factory settings
  when you hold Fn2 (the Menu key) + Esc for 5 seconds. The backlight blinks
  red when it is done.
- **Opening the page and connecting never change anything** on the keyboard;
  only the Send buttons do.
- **Most of these keyboards cannot report their current settings.** The page
  remembers what you last sent from that browser. In the Keys tab, **Send to
  keyboard** sends only what you changed, so turning on turbo mode leaves your
  actuation points alone; **Send all key settings** writes every value on the
  tab. The Lighting and Remap Send buttons write their whole tab. Save a
  settings file as a backup.
- **On older models, key pairs are stored together with the key remapping,**
  so sending either one sends both.
- **Firmware updates are deliberately not included.** A failed update can
  permanently break a keyboard.

## Reporting a result or a problem

Open an issue and say which keyboard and firmware you have (the page shows
both after connecting) and what worked or did not.

On Linux, `sudo python3 roadsobriety.py --log` records every request and
every keyboard reply to `roadsobriety-capture.txt`. Normal typing is not
recorded, with one exception: while Live view is running, the file records
how far each key is pressed. Leave Live view off, or type nothing private
while it is on, before attaching the file.

## Security

- **The page** loads nothing from the internet and sends nothing to it. A
  content security policy inside the file allows only the page's own script
  and style, so nothing else can run in it.
- **The Linux helper** opens the keyboard as administrator and then
  permanently gives up administrator rights before it accepts any connection.
  It listens only on this computer (`127.0.0.1`), and answers only requests
  that carry a random secret created for that run, use the exact address, and
  come from your own user account; a connection whose owner it cannot
  determine is refused. If your browser runs under a different account (some
  sandboxed browsers do), the helper asks you in its window before allowing
  it. It starts your browser through a private file, so the secret never
  appears in a command line other users can see.
- **Firmware-update commands are never sent,** and the helper refuses to
  forward them even if something else asks it to.
- **Settings files** are checked value by value when loaded; anything
  unexpected is replaced with a default.
- If you unplug the keyboard while the helper is running, close the helper
  and start it again.

To report a security problem privately, see `SECURITY.md`.

## Why it should keep working

The page is one self-contained file of plain HTML and JavaScript with every
model's data inside it. The helper uses only the Python standard library and
the Linux kernel's `hidraw` interface. There is nothing to update and nothing
to download.

## Building

`roadsobriety.html` is generated. Edit the files in `src/` and run
`python3 build.py`. `src/data.json` holds the per-model tables.
`python3 roadsobriety.py --fake` runs the page against a simulated keyboard.

## Testing

- `node tests/run.cjs` checks the exact packets for eight keyboards against
  stored checksums, runs every model at twenty firmware versions through every
  feature, feeds thousands of broken settings files to the loader, and checks
  that the helper's simulated keyboard behaves like the one in the tests.
- `node tests/ui.cjs` opens the real page in headless Chrome against the
  helper's simulated keyboard, uses every tab the way a person would for five
  models, and compares every packet the page sends with stored checksums.
- `python3 tests/test_helper.py` checks the Linux helper.
- `python3 tests/lint.py` checks line length, whitespace and syntax.

None of them needs any installed packages (the page test needs Chrome or
Chromium and Node 22). All run automatically on every change.

## Releases

Each release on GitHub has the page, the helper and a `SHA256SUMS` file to
check them with `sha256sum -c SHA256SUMS`. Changes are listed in
`CHANGELOG.md`.

## License

GPL-3.0-or-later. See `LICENSE`. You may use, share and change this
program; if you distribute a changed version, it must stay under the same
license with its source available. There is no warranty.

## Related projects

Other community tools for these keyboards exist and may suit you better.
Searching GitHub for "DrunkDeer" will find them.

## Trademarks

DrunkDeer and the model names used here are trademarks of their respective
owners. They are used only to say which keyboards this program works with.
RoadSobriety is not affiliated with, endorsed by or sponsored by them, and
uses none of their logos or product images.
