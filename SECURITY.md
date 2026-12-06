# Security

## Reporting a problem

Please report security problems privately through GitHub:
https://github.com/duneshell/RoadSobriety/security/advisories/new

Do not open a public issue for something that could put users at risk before it is fixed.
You will get an answer as soon as possible, and credit in the release notes if you want it.

## Supported versions

Only the latest release, and the page hosted at https://duneshell.github.io/RoadSobriety/, get fixes.

## What the program does on your computer

**The page** (`roadsobriety.html`) runs in your browser. A content security policy inside the file
allows only its own script and style, identified by their hashes; it loads nothing from the internet
and sends nothing to it. It talks to the keyboard through the browser's WebHID permission prompt, or
on Linux through the helper below. It keeps your settings in the browser's storage for the page.

**The Linux helper** (`roadsobriety.py`) is started with `sudo` because Linux only lets the
administrator open the keyboard directly. It:

- opens the keyboard, then permanently gives up administrator rights before it accepts any connection
- listens only on this computer (`127.0.0.1`)
- answers only requests that carry a random secret created for that run, use the exact address
  (`Host` header), and come from your own user account; a connection whose owner it cannot determine
  is refused, and a browser running under another account must be confirmed in the helper's window
- starts your browser through a private file (readable only by you) so the secret does not appear in
  a command line other users can list
- never forwards firmware-update commands, even if something asks it to
- with `--log`, writes a capture file readable only by you; it does not follow links planted in its
  place

**Settings files** are checked value by value when loaded; anything unexpected is replaced with a
default. The loader is tested with thousands of malformed files on every change.

## Out of scope

The keyboards' own firmware, and the vendor's tools.
