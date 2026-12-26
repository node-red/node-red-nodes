const assert = require("assert");
const fs = require("fs");
const https = require("https");
const path = require("path");
const EventEmitter = require("events");
const helper = require("node-red-node-test-helper");
const sinon = require("sinon");
const pushoverNode = require("../../../social/pushover/57-pushover.js");

helper.init(require.resolve("node-red"));

const jpeg = path.join(__dirname, "../../utility/exif/test.jpeg");

// The real pushover-notifications library is used, with https.request faked so nothing is sent
describe("pushover node", function() {
    let requests, reply, networkError;

    beforeEach(function(done) {
        requests = [];
        reply = '{"status":1}';
        networkError = undefined;
        sinon.stub(https, "request").callsFake(function(options, callback) {
            const req = new EventEmitter();
            req.write = body => { requests.push(body.toString("latin1")); };
            req.end = () => setImmediate(function() {
                if (networkError) { req.emit("error", networkError); return; }
                const res = new EventEmitter();
                callback(res);
                res.emit("data", reply);
                res.emit("end");
            });
            return req;
        });
        helper.startServer(done);
    });

    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
        sinon.restore();
    });

    async function load(config, credentials = {deviceid:"user", pushkey:"token"}) {
        await helper.load(pushoverNode, [Object.assign({id:"n", type:"pushover"}, config)], {n:credentials});
        const node = helper.getNode("n");
        const errors = [];
        node.on("call:error", call => errors.push({text:String(call.firstArg), msg:call.args[1]}));
        return {
            node: node,
            errors: errors,
            send: async msg => { node.receive(msg); await new Promise(resolve => setTimeout(resolve, 30)); }
        };
    }

    // the value of a form field in the last request
    function field(name) {
        const match = requests[requests.length - 1].match(new RegExp('name="' + name + '"\r\n\r\n(.*)\r\n'));
        return match ? match[1] : undefined;
    }

    it("sends the payload, title and keys", async function() {
        const {send, errors} = await load();
        await send({payload:"hello", topic:"subject"});
        assert.strictEqual(field("message"), "hello");
        assert.strictEqual(field("title"), "subject");
        assert.strictEqual(field("user"), "user");
        assert.strictEqual(field("token"), "token");
        assert.strictEqual(errors.length, 0);
    });

    it("does not send without credentials", async function() {
        const {send, node} = await load({}, {});
        await send({payload:"hello"});
        assert.strictEqual(requests.length, 0);
        assert.ok(node.warn.calledWith("Pushover credentials not set."));
    });

    describe("priority", function() {
        [[undefined, 2, "2"], ["", 2, "2"], [0, 2, "2"], ["0", 2, "2"], ["1", 2, "1"], ["-1", 2, "-1"],
            ["0", undefined, "0"], ["", 5, "2"], ["", -5, "-2"]
        ].forEach(function([configured, fromMsg, expected]) {
            it("node " + JSON.stringify(configured) + " and msg " + fromMsg + " gives " + expected, async function() {
                const {send} = await load({priority:configured});
                await send({payload:"x", priority:fromMsg});
                // the library leaves out a numeric 0
                assert.strictEqual(field("priority") || "0", expected);
            });
        });
    });

    describe("attachments", function() {
        const png = Buffer.from("89504e470d0a1a0a", "hex");
        const gif = Buffer.from("GIF89a");
        const image = fs.readFileSync(jpeg);

        [["a file path", jpeg, "test.jpeg"],
            ["a JPEG buffer", image, "image.jpg"],
            ["a base64 JPEG buffer", Buffer.from(image.toString("base64")), "image.jpg"],
            ["a PNG buffer", png, "image.png"],
            ["a GIF buffer", gif, "image.gif"],
            ["an unknown buffer", Buffer.from([0, 1, 2]), "attachment"],
            ["a name and data object", {name:"own.png", data:png}, "own.png"]
        ].forEach(function([description, attachment, filename]) {
            it("names " + description + " " + filename, async function() {
                const {send, errors} = await load();
                await send({payload:"x", attachment:attachment});
                assert.ok(requests[0].includes('name="attachment"; filename="' + filename + '"\r\n'));
                assert.strictEqual(errors.length, 0);
            });
        });
    });

    describe("errors include the msg", function() {
        async function failure(msg) {
            const {send, errors} = await load();
            await send(msg);
            assert.strictEqual(errors.length, 1);
            assert.strictEqual(errors[0].msg, msg);
            return errors[0].text;
        }

        it("when Pushover rejects the message", async function() {
            reply = '{"status":0,"errors":["user identifier is invalid"]}';
            assert.match(await failure({payload:"x"}), /user identifier is invalid/);
        });

        it("when the reply is not JSON", async function() {
            reply = "Bad Gateway";
            assert.match(await failure({payload:"x"}), /Bad Gateway/);
        });

        it("on a network error", async function() {
            networkError = new Error("offline");
            assert.match(await failure({payload:"x"}), /offline/);
        });

        it("on a network error with a file attachment", async function() {
            networkError = new Error("offline");
            assert.match(await failure({payload:"x", attachment:jpeg}), /offline/);
        });

        it("when the attachment file cannot be read", async function() {
            assert.match(await failure({payload:"x", attachment:path.join(__dirname, "missing")}), /File Read Error/);
        });

        it("when the attachment is the wrong type", async function() {
            assert.match(await failure({payload:"x", attachment:5}), /attachment property/);
        });
    });
});