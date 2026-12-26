'use strict';
// node test/mock-tv.test.js : läuft komplett gegen einen simulierten TV.
const assert = require('assert');
const http = require('http');
const Module = require('module');
const { WebSocketServer } = require('ws');
const { EventEmitter } = require('events');

class FakeAdapter extends EventEmitter {
    constructor() { super(); this.namespace = 'samsung-tizen.0'; this.states = {}; this.objects = {}; this.logs = [];
        const l = lvl => m => this.logs.push(lvl + ' ' + m); this.log = { info: l('info'), warn: l('warn'), error: l('error'), debug: l('debug') }; this.config = {}; }
    async setObjectNotExistsAsync(id, o) { this.objects[id] = o; }
    async subscribeStatesAsync() {}
    async setStateChangedAsync(id, v) { this.states[id] = v; }
    async setStateAsync(id, v, ack) { this.states[id.replace('samsung-tizen.0.', '')] = v; this.lastAck = ack; }
    async extendForeignObjectAsync(id, o) { this.saved = o.native.token; }
    setTimeout() { return 1; } clearTimeout() {}
}
const load = Module._load;
Module._load = (r, ...a) => (r === '@iobroker/adapter-core' ? { Adapter: FakeAdapter } : load(r, ...a));
const TV = require('../src/samsung-tizen');
const make = require('../src/main.js');

(async () => {
    const tv = { power: 'on', visible: '3201512006963', vol: 30, mute: 0, keys: [], tokens: [], allow: true };
    const srv = http.createServer((q, s) => {
        let b = ''; q.on('data', c => (b += c)); q.on('end', () => {
            if (q.url.startsWith('/upnp')) {
                const v = b.match(/<DesiredVolume>(\d+)/), m = b.match(/<DesiredMute>(\d)/);
                if (v) tv.vol = +v[1]; if (m) tv.mute = +m[1];
                return s.end(`<CurrentVolume>${tv.vol}</CurrentVolume><CurrentMute>${tv.mute}</CurrentMute>`);
            }
            const app = q.url.match(/applications\/(.+)/);
            if (app) {
                if (app[1] === 'missing') { s.statusCode = 404; return s.end('{}'); }
                if (q.method === 'POST') { tv.visible = app[1]; return s.end('{"ok":true}'); }
                return s.end(JSON.stringify({ id: app[1], visible: app[1] === tv.visible }));
            }
            s.end(JSON.stringify({ device: { PowerState: tv.power, modelName: 'M', name: 'N', OS: 'Tizen' } }));
        });
    });
    new WebSocketServer({ server: srv }).on('connection', (w, q) => {
        tv.tokens.push(new URL(q.url, 'http://x').searchParams.get('token'));
        if (!tv.allow) return w.send('{"event":"ms.channel.unauthorized"}');
        w.send('{"event":"ms.channel.connect","data":{"token":4711}}');
        w.on('message', d => { const k = JSON.parse(d).params.DataOfCmd; tv.keys.push(k); if (k === 'KEY_POWER') tv.power = tv.power === 'on' ? 'standby' : 'on'; });
    });
    await new Promise(r => srv.listen(8001, '127.0.0.9', r));

    const a = make({}); a.config = { host: '127.0.0.9', port: 8001, pollInterval: 10, macAddress: 'AA:BB:CC:DD:EE:FF' };
    await a.onReady(); a.tv.upnpPort = 8001; await a.poll();
    assert.deepStrictEqual([a.states.power, a.states.currentApp, a.states.volume, a.states.mute], [true, 'Plex', 30, false]);
    assert.strictEqual(tv.tokens.length, 0, 'Abfragen dürfen keine Kopplung auslösen');
    const set = (dp, val) => a.onStateChange('samsung-tizen.0.' + dp, { val, ack: false });
    await set('apps.cinema', true); await a.poll(); assert.strictEqual(a.states.currentApp, 'Toubkal Cinema');
    await set('launchApp', 'netflix'); assert.strictEqual(tv.visible, '3201907018807');
    await set('apps.plex', false); assert.strictEqual(tv.visible, '3201907018807');
    await set('volume', 12); await set('mute', true); await a.poll(); assert.deepStrictEqual([a.states.volume, a.states.mute], [12, true]);
    assert.strictEqual(tv.tokens.length, 0);
    await Promise.all([set('keys.KEY_UP', true), set('sendKey', 'KEY_HOME')]);
    assert.strictEqual(tv.tokens.length, 1, 'nur eine Verbindung'); assert.strictEqual(a.saved, '4711'); assert.strictEqual(tv.keys.length, 2);
    await set('power', true); assert.strictEqual(tv.keys.length, 2, 'schon an: kein KEY_POWER');
    await set('power', false); await new Promise(r => setTimeout(r, 50)); await a.poll(); assert.strictEqual(a.states.power, false); assert.strictEqual(a.states.currentApp, '');
    await set('launchApp', 'missing'); await set('sendKey', 'rm -rf');
    assert.strictEqual(a.logs.filter(l => l.startsWith('warn')).length, 2);
    assert(!a.logs.join().includes('4711'), 'Token darf nicht ins Log');
    const t2 = new TV({ ip: '127.0.0.9', port: 8001, logger: a.log }); tv.allow = false;
    await assert.rejects(t2.sendKey('KEY_UP'), /abgelehnt/); assert.strictEqual(t2.ws, null);
    assert.strictEqual(await new TV({ ip: '127.0.0.10', logger: a.log }).getDeviceInfo(), null);
    const w = new TV({ ip: '127.0.0.10', mac: 'AA:BB:CC:DD:EE:FF', logger: a.log, wakeInterval: 5, wakeTimeout: 200 });
    let sent = 0; w.sendWakePacket = async p => { assert.strictEqual(p.length, 102); sent++; };
    const answers = [null, null, { PowerState: 'standby' }, { PowerState: 'on' }]; w.getDeviceInfo = async () => answers.shift() || null;
    await w.wake(); assert.strictEqual(sent, 4, 'Pakete wiederholen, bis der TV an ist');
    await assert.rejects(w.wake(), /reagiert nicht/);
    sent = 0; const waking = w.wake(); w.cancelWake(); await waking; assert.strictEqual(sent, 1, 'Ausschalten bricht das Wecken ab');
    console.log('alle Tests ok'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
