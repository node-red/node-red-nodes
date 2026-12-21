var assert = require("assert");
var EventEmitter = require("events");
var helper = require("node-red-node-test-helper");
var proxyquire = require("proxyquire");
var sinon = require("sinon");

helper.init(require.resolve("node-red"));

describe("ping node", function() {
    var platform, processes, received, clock;

    // Stand in for the ping command so no network is needed
    function spawn(cmd, args) {
        var child = new EventEmitter();
        child.cmd = cmd;
        child.args = args;
        child.pid = 1;
        child.stdout = new EventEmitter();
        child.stderr = new EventEmitter();
        child.stderr.setEncoding = () => {};
        child.kill = sinon.spy();
        child.finish = (code, output) => {
            if (output) { child.stdout.emit("data", output); }
            child.emit("exit", code);
            child.emit("close", code);
        };
        processes.push(child);
        return child;
    }
    var pingNode = proxyquire("../../../io/ping/88-ping.js", {
        child_process: {spawn:spawn},
        os: {platform:() => platform}
    });

    beforeEach(function(done) { platform = "linux"; processes = []; helper.startServer(done); });
    afterEach(async function() {
        if (clock) { clock.restore(); clock = null; }
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
    });

    async function load(config) {
        await helper.load(pingNode, [
            Object.assign({id:"n", type:"ping", mode:"triggered", host:"", timer:"20", wires:[["out"]]}, config),
            {id:"out", type:"helper"}
        ]);
        received = [];
        helper.getNode("out").on("input", msg => received.push(msg));
        return helper.getNode("n");
    }
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    [
        ["linux", "64 bytes from 1.2.3.4: icmp_seq=1 ttl=64 time=0.45 ms", 0.45, "-c"],
        ["darwin", "64 bytes from 1.2.3.4: icmp_seq=0 ttl=57 time=12.3 ms", 12.3, "-t"],
        ["win32", "Reply from 1.2.3.4: bytes=32 time=12ms TTL=117", 12, "-n"]
    ].forEach(function([name, output, time, option]) {
        it("returns the round trip time on " + name, async function() {
            platform = name;
            var node = await load();
            node.receive({payload:"1.2.3.4"});
            await sleep(20);
            assert.strictEqual(processes[0].cmd, "ping");
            assert.ok(processes[0].args.includes(option));
            assert.strictEqual(processes[0].args.at(-1), "1.2.3.4");
            processes[0].finish(0, output);
            await sleep(20);
            assert.strictEqual(received[0].payload, time);
            assert.strictEqual(received[0].topic, "1.2.3.4");
        });
    });

    it("returns false when the host does not answer", async function() {
        var node = await load();
        node.receive({payload:"1.2.3.4"});
        await sleep(20);
        processes[0].finish(1);
        await sleep(20);
        assert.strictEqual(received[0].payload, false);
    });

    it("pings each host in a comma separated list", async function() {
        var node = await load({host:"a, b,"});
        node.receive({payload:"ignored"});
        await sleep(20);
        assert.deepStrictEqual(processes.map(p => p.args.at(-1)), ["a", "b"]);
    });

    it("accepts an array of hosts and limits the timeout", async function() {
        var node = await load();
        node.receive({payload:[{host:"a", timeout:10}, {host:"b", timeout:99999}]});
        await sleep(20);
        processes.forEach(p => p.finish(1));
        await sleep(20);
        assert.deepStrictEqual(received.map(m => m.ping.timeout), [1000, 30000]);
    });

    it("applies the selected protocol", async function() {
        var node = await load({protocol:"IPv4"});
        node.receive({payload:"a"});
        await sleep(20);
        assert.ok(processes[0].args.includes("-4"));
    });

    it("reports a missing ping command", async function() {
        var node = await load();
        var errors = [];
        node.on("call:error", call => errors.push(call.firstArg));
        node.receive({payload:"a"});
        await sleep(20);
        processes[0].emit("error", {code:"ENOENT"});
        processes[0].emit("close", -2);
        await sleep(20);
        assert.match(errors[0], /ping command not found/);
        assert.strictEqual(received.length, 0);
    });

    it("pings on a timer and stops when closed", async function() {
        clock = sinon.useFakeTimers({toFake:["setInterval", "clearInterval"]});
        var node = await load({mode:"timed", host:"a", timer:"5"});
        clock.tick(5000);
        assert.strictEqual(processes.length, 1);
        await node.close();
        clock.tick(10000);
        assert.strictEqual(processes.length, 1);
    });
});
