var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");
var helper = require("node-red-node-test-helper");
var tailNode = require("../../../storage/tail/28-tail.js");

helper.init(require.resolve("node-red"));

describe("tail node", function() {
    this.timeout(10000);
    var dir, file, received;

    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

    beforeEach(function(done) {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-tail-"));
        file = path.join(dir, "log.txt");
        fs.writeFileSync(file, "old line\n");
        helper.startServer(done);
    });

    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
        fs.rmSync(dir, { recursive: true, force: true });
    });

    async function load(config) {
        received = [];
        await helper.load(tailNode, [
            Object.assign({ id: "n", type: "tail", filename: file, filetype: "text", split: "", wires: [["out"]] }, config),
            { id: "out", type: "helper" }
        ]);
        helper.getNode("out").on("input", msg => received.push(msg));
        await sleep(100); // Give fs.watch time to attach before appending
        return helper.getNode("n");
    }

    async function waitFor(count) {
        for (let i = 0; i < 100 && received.length < count; i++) { await sleep(50); }
        assert.strictEqual(received.length, count);
    }

    it("sends only lines added after it starts", async function() {
        await load();
        fs.appendFileSync(file, "one\ntwo\r\n\n");
        await waitFor(2);
        assert.deepStrictEqual(received.map(m => m.payload), ["one", "two"]);
        assert.strictEqual(received[0].topic, file);
    });

    it("uses a custom separator", async function() {
        await load({ split: "\\t" });
        fs.appendFileSync(file, "a\tb\t");
        await waitFor(2);
        assert.deepStrictEqual(received.map(m => m.payload), ["a", "b"]);
    });

    it("sends buffers in binary mode", async function() {
        await load({ filetype: "binary" });
        var bytes = Buffer.from([0, 10, 255]);
        fs.appendFileSync(file, bytes);
        await waitFor(1);
        assert.deepStrictEqual(received[0].payload, bytes);
    });

    it("starts and stops using msg.filename", async function() {
        var node = await load({ filename: "" });
        node.receive({ filename: file });
        await sleep(100);
        fs.appendFileSync(file, "one\n");
        await waitFor(1);
        node.receive({ filename: "" });
        await sleep(100);
        fs.appendFileSync(file, "two\n");
        await sleep(300);
        assert.strictEqual(received.length, 1);
    });

    it("reports an error for a message without a filename", async function() {
        var node = await load({ filename: "" });
        var errors = 0;
        node.on("call:error", () => errors++);
        node.receive({ payload: "x" });
        await sleep(100);
        assert.strictEqual(errors, 1);
    });
});
