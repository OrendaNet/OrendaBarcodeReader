Orenda Barcode Reader 0.2.0 adds configurable production control and an Orenda design refresh.

- Map a barcode to Start production on selected machines, with a product and worker.
- Map another barcode to Stop production on selected machines.
- Configure rules in the app. Leading zeros are preserved. Save and enable rules to authorize background scanning after the page closes.
- See each machine's result. Repeated starts preserve matching production. Conflicting active work is not replaced. Failed or overlapping scans are never queued for automatic replay.
- Persistent settings survive app restarts. Recent scan activity remains in memory.
- Use approved USB HID/serial readers or a keyboard scanner in the barcode field.
- Teal, navy and lime Orenda design, responsive layout, clear rule editor and live activity view.

Requires MES 0.1.57+, Edge Manager 0.2.81+ and SDK 2 support (Platform 0.2.67+). Upgrade these components before enabling production control. The Box administrator must approve the selected machines, MES production operations, background operation and the specific USB reader. Market publication does not grant these local permissions.

MES production start/stop changes production records. It does not send physical machine start/stop commands.
