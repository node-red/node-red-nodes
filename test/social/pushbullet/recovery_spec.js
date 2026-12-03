var assert = require("assert");
var proxyquire = require("proxyquire");
var helper = require("node-red-node-test-helper");

describe("pushbullet account lookup recovery", function() {
    var accountCallbacks;
    var pushes;
    var nodeModule;

    beforeEach(function(done) {
        accountCallbacks = [];
        pushes = [];
        nodeModule = proxyquire("../../../social/pushbullet/57-pushbullet.js", {
            pushbullet: function() {
                this.me = function(cb) { accountCallbacks.push(cb); };
                this.history = function(opts, cb) { cb(null, {pushes: [{modified: 0}]}); };
                this.note = function(device, title, body, cb) {
                    pushes.push({device: device, body: body});
                    cb(null, {});
                };
            }
        });
        helper.startServer(done);
    });

    afterEach(function(done) {
        helper.unload().then(function() { helper.stopServer(done); });
    });

    function load(deviceid) {
        return helper.load(nodeModule, [
            {id: "config", type: "pushbullet-config"},
            {id: "out", type: "pushbullet", config: "config", pushtype: "note"}
        ], {config: {apikey: "synthetic"}, out: {deviceid: deviceid || ""}});
    }

    function settled() {
        return new Promise(function(resolve) { setImmediate(resolve); });
    }

    it("retries a failed startup lookup when the next message arrives", async function() {
        await load();
        accountCallbacks.shift()(new Error("network unavailable"));
        await settled();
        helper.getNode("out").receive({payload: "after reconnection"});
        await settled();
        assert.strictEqual(accountCallbacks.length, 1);
        accountCallbacks.shift()(null, {email: "test@example.invalid"});
        await settled();
        assert.deepStrictEqual(pushes, [{device: "test@example.invalid", body: "after reconnection"}]);
    });

    it("shares a pending retry and caches a successful lookup", async function() {
        await load();
        accountCallbacks.shift()(new Error("network unavailable"));
        await settled();
        var out = helper.getNode("out");
        out.receive({payload: "one"});
        out.receive({payload: "two"});
        await settled();
        assert.strictEqual(accountCallbacks.length, 1);
        accountCallbacks.shift()(null, {email: "test@example.invalid"});
        await settled();
        out.receive({payload: "three"});
        await settled();
        assert.strictEqual(accountCallbacks.length, 0);
        assert.deepStrictEqual(pushes.map(function(p) { return p.body; }), ["one", "two", "three"]);
    });

    it("does not retry in a background loop while offline", async function() {
        await load();
        accountCallbacks.shift()(new Error("network unavailable"));
        await settled();
        assert.strictEqual(accountCallbacks.length, 0);
        helper.getNode("out").receive({payload: "still offline"});
        await settled();
        assert.strictEqual(accountCallbacks.length, 1);
        accountCallbacks.shift()(new Error("still unavailable"));
        await settled();
        assert.strictEqual(accountCallbacks.length, 0);
        assert.deepStrictEqual(pushes, []);
    });

    it("can send to an explicit device when the account lookup failed", async function() {
        await load("device-id");
        accountCallbacks.shift()(new Error("account lookup unavailable"));
        await settled();
        helper.getNode("out").receive({payload: "direct"});
        await settled();
        assert.deepStrictEqual(pushes, [{device: "device-id", body: "direct"}]);
        assert.strictEqual(accountCallbacks.length, 0);
    });
});
