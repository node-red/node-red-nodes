var assert = require("assert");
var EventEmitter = require("events");
var helper = require("node-red-node-test-helper");
var proxyquire = require("proxyquire").noCallThru();

// Replace only the hardware boundary; run the real nodes and serial pool.
class SerialPortStub extends EventEmitter {
    constructor(options, callback) {
        super();
        this.path = options.path;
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

describe("Serial control reconnects", function() {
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
        await result;
    }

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
