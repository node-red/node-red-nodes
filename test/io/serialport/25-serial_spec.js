var assert = require("assert");
var EventEmitter = require("events");
var helper = require("node-red-node-test-helper");
var proxyquire = require("proxyquire").noCallThru();
var sinon = require("sinon");

// Replace only the hardware boundary; run the real nodes and serial pool.
class SerialPortStub extends EventEmitter {
    constructor(options, callback) {
        super();
        this.path = options.path;
        this.baudRate = options.baudRate;
        this.isOpen = false;
        setImmediate(() => {
            this.isOpen = true;
            this.emit("open");
            callback(null);
        });
    }
    close(callback) {
        setImmediate(() => {
            this.isOpen = false;
            this.emit("close");
            callback();
        });
    }
    update(options, callback) {
        setImmediate(() => {
            if (this.updateError) { return callback(this.updateError); }
            this.baudRate = options.baudRate;
            callback(null);
        });
    }
    flush() { this.flushed = true; }
    write(data, callback) {
        this.emit("write", data);
        if (callback) { callback(); }
    }
}

var serialNode = proxyquire("../../../io/serialport/25-serial.js", {
    serialport: {SerialPort: SerialPortStub}
});

function drain() {
    return new Promise(resolve => setImmediate(() => setImmediate(resolve)));
}

function once(emitter, event) {
    return new Promise(resolve => emitter.once(event, resolve));
}

describe("Serial control", function() {
    before(function(done) { helper.startServer(done); });
    after(function(done) { helper.stopServer(done); });
    afterEach(function() { return helper.unload(); });

    async function load(type, bin) {
        var flow = [
            {id:"config", type:"serial-port", serialport:"/test/serial", serialbaud:"9600", bin:bin, newline:"\\n", out:"char", responsetimeout:1000},
            {id:"input", type:type, serial:"config", wires:[["output"]]},
            {id:"second", type:"serial in", serial:"config", wires:[["second-output"]]},
            {id:"control", type:"serial control", serial:"config", wires:[["control-output"]]},
            {id:"output", type:"helper"},
            {id:"second-output", type:"helper"},
            {id:"control-output", type:"helper"}
        ];
        await helper.load(serialNode, flow);
        var node = helper.getNode("input");
        if (!node.port.serial.isOpen) { await once(node.port.serial, "open"); }
        var received = [];
        var second = [];
        helper.getNode("output").on("input", msg => received.push(msg));
        helper.getNode("second-output").on("input", msg => second.push(msg));
        return {node:node, received:received, second:second};
    }

    async function control(payload) {
        var result = once(helper.getNode("control-output"), "input");
        helper.getNode("control").receive({payload:payload});
        return (await result).payload;
    }

    async function setBaud(node, baudrate) {
        node.receive({baudrate:baudrate});
        await drain();
    }

    ["serial out", "serial request"].forEach(function(type) {
        describe("baudrate sent to " + type, function() {
            it("is reported by serial control", async function() {
                var state = await load(type);
                await setBaud(state.node, "19200");
                assert.strictEqual(state.node.port.serial.baudRate, 19200);
                assert.strictEqual((await control({})).serialbaud, 19200);
            });

            it("is not reported if the update fails", async function() {
                var state = await load(type);
                var errors = [];
                state.node.on("call:error", call => errors.push(call));
                state.node.port.serial.updateError = new Error("update failed");
                await setBaud(state.node, "19200");
                assert.strictEqual(errors.length, 1);
                assert.strictEqual((await control({})).serialbaud, 9600);
            });

            it("is kept after an unexpected close", async function() {
                var state = await load(type);
                var previous = state.node.port.serial;
                await setBaud(state.node, "19200");
                var clock = sinon.useFakeTimers({toFake:["setTimeout", "clearTimeout"]});
                try {
                    previous.emit("close");
                    clock.tick(15000);
                } finally {
                    clock.restore();
                }
                var port = state.node.port.serial;
                assert.notStrictEqual(port, previous);
                assert.strictEqual(port.baudRate, 19200);
            });

            it("is kept after stop and restart", async function() {
                var state = await load(type);
                await setBaud(state.node, "19200");
                var closed = once(state.node.port.serial, "close");
                await control({enabled:false});
                await closed;
                await control({enabled:true});
                // serial out re-fetches its port on 'start'
                assert.strictEqual(state.node.port.serial.baudRate, 19200);
            });
        });
    });

    ["serial out", "serial request"].forEach(function(type) {
        it("writes nothing from " + type + " without a payload, but applies baudrate", async function() {
            var state = await load(type);
            var port = state.node.port.serial;
            var writes = 0;
            var errors = [];
            port.on("write", () => writes++);
            state.node.on("call:error", call => errors.push(call));
            state.node.receive({baudrate:"19200"});
            state.node.receive({payload:undefined});
            await drain();
            assert.strictEqual(writes, 0);
            assert.strictEqual(errors.length, 0);
            assert.strictEqual(port.baudRate, 19200);
        });
    });

    [{}, {payload:undefined}, {payload:null}].forEach(function(msg, index) {
        var label = ["no payload", "an undefined payload", "a null payload"][index];
        it("reports the config from serial control for " + label, async function() {
            await load("serial in");
            var result = once(helper.getNode("control-output"), "input");
            helper.getNode("control").receive(Object.assign({}, msg));
            assert.strictEqual((await result).payload.serialbaud, 9600);
        });
    });

    it("isolates the request payload of a serial request from edits by a serial input", async function() {
        var state = await load("serial request");
        var port = state.node.port.serial;
        var written = once(port, "write");
        state.node.receive({payload:Buffer.from("abc")});
        await written;
        port.emit("data", Buffer.from("ok\n"));
        await drain();
        assert.strictEqual(state.received.length, 1);
        assert.strictEqual(state.second.length, 1);
        state.second[0].request_payload[0] = 0;
        assert.strictEqual(state.received[0].request_payload.toString(), "abc");
    });

    ["serial in", "serial out", "serial request"].forEach(function(type) {
        it("keeps the shared port open when only " + type + " is closed", async function() {
            var state = await load(type);
            var port = state.node.port.serial;
            await state.node.close();
            assert.strictEqual(port.isOpen, true);
            port.emit("data", Buffer.from("hi\n"));
            await drain();
            assert.strictEqual(state.second.length, 1);
            assert.strictEqual(state.received.length, 0);
        });
    });

    it("closes the port when the last node using it closes", async function() {
        var state = await load("serial in");
        var port = state.node.port.serial;
        await state.node.close();
        await helper.getNode("second").close();
        await helper.getNode("control").close();
        assert.strictEqual(port.isOpen, false);
    });

    it("does not revive a closed node when the port is restarted", async function() {
        var state = await load("serial in");
        var config = helper.getNode("config");
        var before = config.listenerCount("start");
        await state.node.close();
        assert.strictEqual(config.listenerCount("start"), before - 1);
    });

    it("moves serial control to the new port after stop and start", async function() {
        await load("serial in");
        await control({enabled:false});
        await control({enabled:true});
        var control_ = helper.getNode("control");
        assert.strictEqual(control_.port, helper.getNode("second").port);
    });

    it("drops the waiting requests of a closed serial request node", async function() {
        var state = await load("serial request");
        var port = state.node.port;
        state.node.receive({payload:"one"});
        state.node.receive({payload:"two"});
        await drain();
        await state.node.close();
        assert.strictEqual(port.queue.length, 1);
    });

    it("isolates binary replies from in-place edits by a serial input", async function() {
        var state = await load("serial request", "bin");
        var port = state.node.port.serial;
        var written = once(port, "write");
        state.node.receive({payload:"request"});
        await written;
        port.emit("data", Buffer.from([0xff, 0x0a]));
        await drain();
        state.second[0].payload[0] = 0;
        assert.deepStrictEqual(state.received[0].payload, Buffer.from([0xff, 0x0a]));
    });

    ["serial in", "serial request"].forEach(function(type) {
        it("isolates " + type + " from downstream edits on another serial input", async function() {
            var state = await load(type);
            var port = state.node.port.serial;
            helper.getNode("second-output").on("input", function(msg) {
                msg.payload = "modified";
                if (msg.meta) { msg.meta.value = 2; }
            });
            if (type === "serial request") {
                var written = once(port, "write");
                state.node.receive({payload:"request", meta:{value:1}});
                await written;
            }
            port.emit("data", Buffer.from("hello\n"));
            await drain();
            assert.deepStrictEqual(state.second.map(msg => msg.payload), ["modified"]);
            assert.deepStrictEqual(state.received.map(msg => msg.payload), ["hello\n"]);
            if (type === "serial request") {
                assert.strictEqual(state.received[0].meta.value, 1);
                assert.strictEqual(state.received[0].status, "OK");
                assert.strictEqual(state.second[0].status, undefined);
            }
        });

        it("delivers one " + type + " message without a control restart", async function() {
            var state = await load(type);
            var port = state.node.port.serial;
            if (type === "serial request") {
                var written = once(port, "write");
                state.node.receive({payload:"request"});
                await written;
            }
            port.emit("data", Buffer.from("control\n"));
            await drain();
            assert.deepStrictEqual(state.received.map(msg => msg.payload), ["control\n"]);
            assert.deepStrictEqual(state.second.map(msg => msg.payload), ["control\n"]);
        });

        it("delivers one " + type + " message after repeated enable", async function() {
            var state = await load(type);
            var port = state.node.port.serial;
            await control({enabled:true});
            await control({enabled:"true"});
            await control({enabled:true});
            if (type === "serial request") {
                var written = once(port, "write");
                state.node.receive({payload:"request"});
                await written;
            }
            port.emit("data", Buffer.from("reading\n"));
            await drain();
            assert.deepStrictEqual(state.received.map(msg => msg.payload), ["reading\n"]);
            assert.deepStrictEqual(state.second.map(msg => msg.payload), ["reading\n"]);
        });

        it("reattaches " + type + " once after stop and restart", async function() {
            var state = await load(type);
            for (var i = 0; i < 2; i++) {
                var previous = state.node.port.serial;
                var closed = once(previous, "close");
                await control({enabled:false});
                await closed;
                await control({enabled:true});
                var port = state.node.port.serial;
                if (!port.isOpen) { await once(port, "open"); }
                assert.notStrictEqual(port, previous);
                await control({enabled:true});
                if (type === "serial request") {
                    var written = once(port, "write");
                    state.node.receive({payload:"request"});
                    await written;
                }
                port.emit("data", Buffer.from("reading" + i + "\n"));
                await drain();
            }
            assert.deepStrictEqual(state.received.map(msg => msg.payload), ["reading0\n", "reading1\n"]);
            assert.deepStrictEqual(state.second.map(msg => msg.payload), ["reading0\n", "reading1\n"]);
        });
    });
});