# Orenda Barcode Reader

Orenda Barcode Reader reads approved USB or keyboard scanners and controls MES production through configurable barcode rules. It uses the shared Orenda design and Edge Console authentication.

## Install

Install from Orenda App Market. Production integration requires MES 0.1.58+, Edge Manager 0.2.82+ and SDK 2 support (Platform 0.2.67+). During installation, approve the selected machines, the `production.catalog`, `production.start` `production.stop` and `production.status` operations on MES, and background operation. For USB scanning, approve the specific reader under `usb:read`.

Open the app from Edge Console. In **Production rules**, add a barcode, choose Start or Stop, and select one or more machines. Start rules also select a product and an active worker. Leading zeros are preserved. Save and enable production control. The selected machines are a fixed list; adding a new MES machine does not silently add it to an existing rule.

Enabled rules continue to read the approved USB scanner after the page closes. A keyboard scanner must type into the barcode field and submit it. The field can also be used for manual entry. Each matched scan immediately changes MES production records and shows a result for each machine. It does not send physical machine commands.

Matching active production is preserved. A conflicting product or worker requires an explicit Stop first. Rapid duplicate scans are ignored; overlapping scans and failed requests are not queued or replayed. Review the per-machine outcome before scanning again. Disable and save unchanged rules to pause production control even if MES is offline.

Rules, reader selection and the renewable administrator delegation are persisted in the app's private `/data` volume. Access is checked by Edge and MES on every operation. Removing local grants or administrator authority blocks further actions. Recent scan activity is limited to 25 entries in memory. MES retains operation outcomes and production audit records; the raw barcode is not sent to MES. All viewers share this app instance's state.

## Supported scanners

- USB HID keyboard scanners exposed by OrendaBox as an approved `hidraw` device
- USB serial scanners exposed as an approved `serial` device
- Barcode terminators: Enter, keypad Enter, Tab, carriage return, or line feed

A scanner exposed only as a Linux input-event device is not available through the OrendaBox app runtime. Configure it for HID raw or serial mode when the scanner supports either mode.

## Development

Requires Node.js 20 or newer.

```sh
npm run check
npm test
npm run dev
```

`npm run dev` serves the UI at `http://127.0.0.1:3100`. USB calls work only after the app is installed on an OrendaBox with its declared permission approved.

The release workflow builds natively on GitHub's ARM64 runner, publishes a digest-pinned image to GHCR, signs it with Cosign, and attaches a validated market manifest to the GitHub release.
