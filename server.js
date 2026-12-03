'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Production } = require('./production');
const { authenticateEdgeRequest, createRuntimeClient } = require('./sdk');
const { BarcodeDecoder } = require('./barcode');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const PUBLIC = path.join(__dirname, 'public');
const runtime = createRuntimeClient();

class ScannerService {
  constructor(client, { retryMs = 1000, viewerTimeoutMs = 12000 } = {}) {
    this.client = client;
    this.retryMs = retryMs;
    this.viewerTimeoutMs = viewerTimeoutMs;
    this.devices = [];
    this.selectedId = '';
    this.decoder = null;
    this.scans = [];
    this.error = '';
    this.lastDevicesAt = 0;
    this.lastViewerAt = 0;
    this.running = false;
    this.timer = null;
  }

  touch() {
    this.lastViewerAt = Date.now();
    if (!this.running) this.start();
  }

  async refreshDevices(force = false) {
    if (!force && Date.now() - this.lastDevicesAt < 5000) return this.devices;
    const response = await this.client.usb.devices();
    const devices = Array.isArray(response) ? response : response.devices;
    this.devices = (Array.isArray(devices) ? devices : []).filter((device) => device && ['hidraw', 'serial'].includes(device.type));
    this.lastDevicesAt = Date.now();
    if (!this.devices.some((device) => device.id === this.selectedId)) {
      const preferred = this.production?.config.deviceId;
      this.select(preferred ? this.devices.find(d => d.id === preferred)?.id || '' : this.devices[0]?.id || '');
    }
    return this.devices;
  }

  select(id) {
    const device = this.devices.find((item) => item.id === id);
    if (id && !device) throw Object.assign(new Error('Choose an approved barcode reader'), { status: 400 });
    this.selectedId = device?.id || '';
    this.decoder = device ? new BarcodeDecoder(device.type, (value) => this.addScan(value)) : null;
    this.error = '';
  }

  addScan(value) {
    const scan = { id: crypto.randomUUID(), value, scannedAt: new Date().toISOString() };
    this.scans.unshift(scan);
    this.scans.length = Math.min(this.scans.length, 25);
    this.production?.scan(scan).catch(() => { scan.outcome = 'Action failed. Check machine status before scanning again.'; });
    return scan;
  }

  state() {
    return {
      devices: this.devices.map(({ id, name, type, vendor, product }) => ({ id, name: name || product || 'USB barcode reader', type, vendor, product })),
      selectedId: this.selectedId,
      status: !this.selectedId ? 'waiting' : this.error ? 'error' : this.running ? 'listening' : 'idle',
      error: this.error,
      scans: this.scans
    };
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
  }

  async loop() {
    if (!this.running) return;
    let delay = 0;
    try {
      if (!this.production?.config.enabled && Date.now() - this.lastViewerAt > this.viewerTimeoutMs) {
        this.running = false;
        return;
      }
      if (!this.selectedId || !this.decoder) await this.refreshDevices();
      if (this.selectedId && this.decoder) {
        const read = await this.client.usb.read(this.selectedId, { maxBytes: 4096, timeoutMs: 5000 });
        this.decoder.pushRead(read);
        this.error = '';
      } else delay = this.retryMs;
    } catch (error) {
      this.error = safeError(error);
      delay = this.retryMs;
      if (error.status === 403 || error.status === 404) {
        this.selectedId = '';
        this.decoder = null;
      }
    }
    if (this.running) this.timer = setTimeout(() => this.loop(), delay);
  }
}

function safeError(error) {
  const message = String(error?.message || 'Barcode reader is unavailable').replace(/[\r\n\t]/g, ' ').slice(0, 180);
  return message || 'Barcode reader is unavailable';
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(body));
}

function readJson(req, limit = 65536) {
  return new Promise((resolve, reject) => {
    let body = '';
    let failed = false;
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      if (failed) return;
      body += chunk;
      if (body.length > limit) {
        failed = true;
        body = '';
        reject(Object.assign(new Error('Request is too large'), { status: 413 }));
      }
    });
    req.on('end', () => {
      if (failed) return;
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); }
    });
    req.on('error', reject);
  });
}

function serveAsset(route, res) {
  const filename = route === '/' ? 'index.html' : route.slice(1);
  if (!['index.html', 'app.js', 'style.css', 'icon.svg'].includes(filename)) return false;
  const file = path.join(PUBLIC, filename);
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)], 'Cache-Control': filename === 'index.html' ? 'no-store' : 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  res.end(fs.readFileSync(file));
  return true;
}

function createServer(client = runtime, options = {}) {
  const scanner = new ScannerService(client);
  const production = new Production(client, options.configFile);
  scanner.production = production;
  if (production.config.enabled) scanner.start();
  const server = http.createServer(async (req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && route === '/health') return sendJson(res, 200, { ok: true });
    const user = authenticateEdgeRequest(req.headers);
    if (!user) return sendJson(res, 401, { error: 'Open this app from Edge Console to continue' });
    const admin = user.source === 'local-admin' || user.roles.includes('admin');
    const operator = admin || user.roles.includes('operator');
    const delegation = String(req.headers['x-orenda-invocation-context'] || '');
    try {
      if (route === '/api/production/catalog' && req.method === 'GET') return sendJson(res, 200, await production.catalog(delegation));
      if (route === '/api/production' && req.method === 'PUT') {
        if (!admin) return sendJson(res, 403, { error: 'An administrator must configure production rules' });
        const state = await production.save(await readJson(req), delegation);
        if (state.enabled) scanner.start();
        return sendJson(res, 200, state);
      }
      if (route === '/api/scan' && req.method === 'POST') {
        if (!operator) return sendJson(res, 403, { error: 'Production operator access required' });
        const { barcode } = await readJson(req);
        if (typeof barcode !== 'string' || !barcode.trim() || barcode.length > 128) return sendJson(res, 400, { error: 'Enter a barcode' });
        return sendJson(res, 202, scanner.addScan(barcode.trim()));
      }
      if (req.method === 'GET' && route === '/api/state') {
        scanner.touch();
        await scanner.refreshDevices().catch(error => { scanner.error = safeError(error); });
        return sendJson(res, 200, { ...scanner.state(), production: production.state(), canConfigure: admin, canOperate: operator });
      }
      if (req.method === 'POST' && route === '/api/device') {
        if (!admin) return sendJson(res, 403, { error: 'An administrator must select the reader' });
        const { id } = await readJson(req);
        await scanner.refreshDevices(true);
        scanner.select(id);
        production.config.deviceId = id; production.persist();
        scanner.touch();
        return sendJson(res, 200, scanner.state());
      }
      if (req.method === 'POST' && route === '/api/clear') {
        scanner.scans = [];
        return sendJson(res, 200, scanner.state());
      }
      if (req.method === 'GET' && serveAsset(route, res)) return;
      return sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      return sendJson(res, error.status || 503, { error: safeError(error) });
    }
  });
  server.scanner = scanner;
  return server;
}

if (require.main === module) {
  const server = createServer();
  server.listen(Number(process.env.PORT || 3101), process.env.HOST || '127.0.0.1');
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => { server.scanner.stop(); server.close(); });
}

module.exports = { ScannerService, createServer };
