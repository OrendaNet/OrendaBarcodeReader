'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const fail = message => Object.assign(new Error(message), { status: 400 });
function validateRules(rules, catalog) {
  if (!Array.isArray(rules) || rules.length > 50) throw fail('Configure at most 50 barcode rules');
  const codes = new Set();
  return rules.map(rule => {
    if (!rule || typeof rule !== 'object') throw fail('Each rule needs a barcode and an action');
    if (typeof rule.barcode !== 'string' || !rule.barcode.trim() || rule.barcode.length > 128 || codes.has(rule.barcode.trim())) throw fail('Each rule needs a unique barcode (keep leading zeros)');
    codes.add(rule.barcode.trim());
    if (!['start', 'stop'].includes(rule.action)) throw fail('Choose Start or Stop');
    if (!Array.isArray(rule.machineIds) || !rule.machineIds.length || rule.machineIds.length > 200 || new Set(rule.machineIds).size !== rule.machineIds.length || rule.machineIds.some(id => !catalog.machines.some(m => m._id === id))) throw fail('Choose machines available to this app');
    if (rule.action === 'start' && (!catalog.products.some(p => p._id === rule.productId) || !catalog.workers.some(w => w.code === rule.workerCode))) throw fail('Choose a product and an active worker for Start');
    return { id: String(rule.id || crypto.randomUUID()).slice(0, 80), barcode: rule.barcode.trim(), action: rule.action, machineIds: rule.machineIds, ...(rule.action === 'start' ? { productId: rule.productId, workerCode: rule.workerCode } : {}) };
  });
}
class Production {
  constructor(client, filename = path.join(process.env.DATA_DIR || '/data', 'production.json')) {
    this.client = client; this.filename = filename; this.busy = false; this.saving = false; this.error = ''; this.lastScan = new Map();
    this.config = { revision: 0, enabled: false, rules: [], deviceId: '' };
    try {
      const saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
      if (!Number.isInteger(saved.revision) || typeof saved.enabled !== 'boolean' || !Array.isArray(saved.rules) || saved.rules.some(r => !r || typeof r.barcode !== 'string' || !['start', 'stop'].includes(r.action) || !Array.isArray(r.machineIds))) throw new Error('Invalid settings');
      this.config = saved;
    } catch (error) { if (error.code !== 'ENOENT') this.error = 'Saved settings could not be read. Review and save the rules again.'; }
  }
  persist() { fs.mkdirSync(path.dirname(this.filename), { recursive: true }); fs.writeFileSync(this.filename + '.tmp', JSON.stringify(this.config), { mode: 0o600 }); fs.renameSync(this.filename + '.tmp', this.filename); }
  state() { const { grant, ...config } = this.config; return { ...config, busy: this.busy, error: this.error }; }
  async catalog(delegation, machineIds) { return this.client.invokeApp('orenda-mes', 'production.catalog', {}, delegation, { machineIds }); }
  async resolveOutcome(scan, machineId, originalError) {
    // Poll only the saved receipt. Never resubmit an ambiguous production write.
    for (let attempt = 0; attempt < 30; attempt++) {
      let receipt;
      try { receipt = await this.client.invokeApp('orenda-mes', 'production.status', { machineId, eventId: scan.id }, this.config.grant.delegation, { machineIds: [machineId] }); }
      catch { break; }
      if (receipt.state === 'completed') return receipt.result;
      if (receipt.state !== 'pending') break;
      scan.outcome = 'Confirming MES result';
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    return { status: 'error', message: originalError.message + ' Check MES before scanning again.' };
  }
  async save(input, delegation) {
    if (this.busy || this.saving) throw Object.assign(new Error('A scan or settings change is in progress. Try again.'), { status: 409 });
    if (input.revision !== this.config.revision) throw Object.assign(new Error('Settings changed. Reload before saving.'), { status: 409 });
    this.saving = true;
    try {
      if (typeof input.enabled !== 'boolean' || !Array.isArray(input.rules) || input.rules.some(r => !r || !Array.isArray(r.machineIds))) throw fail('Provide production rules and enabled state');
      const machineIds = [...new Set(input.rules.flatMap(r => r.machineIds))];
      // Disabling unchanged rules must remain possible when MES is unavailable.
      const pauseOnly = !input.enabled && JSON.stringify(input.rules) === JSON.stringify(this.config.rules);
      const rules = pauseOnly ? this.config.rules : validateRules(input.rules, machineIds.length ? await this.catalog(delegation, machineIds) : { machines: [], products: [], workers: [] });
      if (input.enabled && !rules.length) throw fail('Add at least one rule before enabling production control');
      const grant = input.enabled ? await this.client.jobs.grant({ delegation, scheduled: true, runId: 'barcode-production', machineIds, ttlSeconds: 86400 }) : null;
      const previous = this.config;
      this.config = { revision: previous.revision + 1, enabled: Boolean(input.enabled), rules, deviceId: previous.deviceId || '', grant };
      try { this.persist(); } catch (error) { this.config = previous; if (grant) await this.client.jobs.revoke(grant.grantId).catch(() => {}); throw error; }
      if (previous.grant) await this.client.jobs.revoke(previous.grant.grantId).catch(() => {});
      this.error = ''; return this.state();
    } finally { this.saving = false; }
  }
  async scan(scan) {
    const rule = this.config.rules.find(r => r.barcode === scan.value);
    if (!this.config.enabled || !rule) { scan.outcome = 'No production action'; return; }
    if (this.busy || this.saving) { scan.outcome = 'Busy — scan again when the current action finishes'; return; }
    const last = this.lastScan.get(scan.value) || 0;
    if (Date.now() - last < 2000) { scan.outcome = 'Duplicate scan ignored'; return; }
    this.lastScan.set(scan.value, Date.now()); this.busy = true; scan.outcome = 'Processing'; scan.results = [];
    try {
      if (!this.config.grant) throw new Error('Enable production control again to authorize the rules');
      if (this.config.grant.expiresAt < Date.now() + 60000) { this.config.grant = await this.client.jobs.renewSchedule(this.config.grant.grantId, { delegation: this.config.grant.delegation }); this.persist(); }
      for (const machineId of rule.machineIds) {
        try {
          const result = await this.client.invokeApp('orenda-mes', 'production.' + rule.action, { machineId, productId: rule.productId, workerCode: rule.workerCode, eventId: scan.id }, this.config.grant.delegation, { machineIds: [machineId] });
          scan.results.push({ machineId, ...result });
        } catch (error) { scan.results.push({ machineId, ...await this.resolveOutcome(scan, machineId, error) }); }
      }
      const failed = scan.results.filter(r => ['error', 'conflict'].includes(r.status)).length;
      scan.outcome = failed ? `${failed} of ${scan.results.length} machines need attention` : scan.results.every(r => r.status === 'unchanged') ? 'Already in the requested state' : rule.action === 'start' ? 'Production started' : 'Production stopped';
      this.error = '';
    } catch (error) { this.error = error.message; scan.outcome = error.message; }
    finally { this.busy = false; }
  }
}
module.exports = { Production, validateRules };
