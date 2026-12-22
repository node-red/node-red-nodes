var assert = require("assert");
var helper = require("node-red-node-test-helper");
var daemonNode = require("../../../utility/daemon/daemon.js");

helper.init(require.resolve("node-red"));

describe("daemon node", function() {
    this.timeout(10000);
    var out, err, rc;

    beforeEach(function(done) { helper.startServer(done); });
    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
    });

    // Run a small Node.js script as the daemon, so the tests work on any platform
    async function load(script, config) {
        await helper.load(daemonNode, [
            Object.assign({id:"n", type:"daemon", command:process.execPath, args:JSON.stringify(["-e", script, "--"]),
                op:"string", cr:false, redo:false, wires:[["out"], ["err"], ["rc"]]}, config),
            {id:"out", type:"helper"},
            {id:"err", type:"helper"},
            {id:"rc", type:"helper"}
        ]);
        out = []; err = []; rc = [];
        helper.getNode("out").on("input", msg => out.push(msg.payload));
        helper.getNode("err").on("input", msg => err.push(msg.payload));
        helper.getNode("rc").on("input", msg => rc.push(msg.payload));
        return helper.getNode("n");
    }
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    async function waitFor(list, count) {
        for (let i = 0; i < 100 && list.length < count; i++) { await sleep(50); }
        assert.strictEqual(list.length, count);
    }
    const echo = "process.stdin.pipe(process.stdout)";

    it("sends stdout, stderr and the exit code to separate outputs", async function() {
        await load("process.stdout.write('o'); process.stderr.write('e'); process.exitCode = 3");
        await waitFor(rc, 1);
        assert.deepStrictEqual([out, err, rc], [["o"], ["e"], [3]]);
    });

    it("splits output into lines", async function() {
        await load("process.stdout.write('a\\nb\\npartial')", {op:"lines"});
        await waitFor(rc, 1);
        assert.deepStrictEqual(out, ["a", "b"]);
    });

    it("writes payloads to stdin, adding a newline if asked", async function() {
        var node = await load(echo, {cr:true});
        node.receive({payload:{a:1}});
        await waitFor(out, 1);
        assert.strictEqual(out[0], "{\"a\":1}\n");
    });

    it("stops and starts on request", async function() {
        var node = await load(echo);
        node.receive({stop:true});
        await waitFor(rc, 1);
        assert.strictEqual(rc[0], "SIGKILL");
        node.receive({start:true});
        node.receive({payload:"again"});
        await waitFor(out, 1);
        assert.strictEqual(out[0], "again");
    });

    it("does not run until started when autorun is off, and appends msg.args", async function() {
        var node = await load("process.stdout.write(process.argv.slice(1).join(','))", {autorun:false});
        await sleep(200);
        assert.strictEqual(rc.length, 0);
        node.receive({start:true, args:"x y"});
        await waitFor(rc, 1);
        assert.deepStrictEqual(out, ["x,y"]);
    });

    it("sends the signal named in msg.kill", async function() {
        var node = await load(echo);
        node.receive({kill:"sigterm"});
        await waitFor(rc, 1);
        assert.strictEqual(rc[0], "SIGTERM");
    });

    [{}, {payload:undefined}, {kill:"SIGINT"}].forEach(function(msg, index) {
        var label = ["no payload", "an undefined payload", "kill while stopped"][index];
        it("ignores a message with " + label, async function() {
            var node = await load(echo, {autorun:false});
            var problems = 0;
            node.on("call:warn", () => problems++);
            node.on("call:error", () => problems++);
            node.receive(Object.assign({}, msg));
            await sleep(100);
            assert.strictEqual(problems, 0);
        });
    });

    it("writes a null payload as text", async function() {
        var node = await load(echo);
        node.receive({payload:null});
        await waitFor(out, 1);
        assert.strictEqual(out[0], "null");
    });

    it("keeps stdout and stderr apart when they arrive together", async function() {
        var node = await load(echo);
        node.child.stdout.emit("data", Buffer.from("o"));
        node.child.stderr.emit("data", Buffer.from("e"));
        await sleep(100);
        assert.deepStrictEqual([out, err], [["o"], ["e"]]);
    });

    it("warns when written to while not running", async function() {
        var node = await load(echo, {autorun:false});
        var warnings = 0;
        node.on("call:warn", () => warnings++);
        node.receive({payload:"x"});
        await sleep(100);
        assert.strictEqual(warnings, 1);
    });
});
