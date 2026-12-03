const assert = require("assert");
const net = require("net");
const helper = require("node-red-node-test-helper");
const stompNode = require("../../../io/stomp/18-stomp");

describe("stomp output payloads", function() {
    let server;
    let received;
    beforeEach(function(done) { helper.startServer(done); });
    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
        if (server) { await new Promise(resolve => server.close(resolve)); }
    });

    async function send(payload) {
        const sent = new Promise(resolve => { received = resolve; });
        server = net.createServer(function(socket) {
            let input = "";
            socket.on("data", function(data) {
                input += data.toString();
                let end;
                while ((end = input.indexOf("\0")) !== -1) {
                    const frame = input.slice(0, end);
                    input = input.slice(end + 1);
                    if (frame.startsWith("CONNECT\n")) {
                        socket.write("CONNECTED\nsession:test\n\n\0");
                    } else if (frame.startsWith("SEND\n")) {
                        received(frame.slice(frame.indexOf("\n\n") + 2));
                    } else if (frame.startsWith("DISCONNECT\n")) {
                        socket.end();
                    }
                }
            });
        });
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        await helper.load(stompNode, [
            {id: "server", type: "stomp-server", server: "127.0.0.1", port: server.address().port,
                protocolversion: "1.0", reconnectretries: 0, reconnectdelay: 1},
            {id: "out", type: "stomp out", server: "server", topic: "/queue/test"}
        ]);
        const config = helper.getNode("server");
        if (!config.connected) { await new Promise(resolve => config.client.once("connect", resolve)); }
        helper.getNode("out").receive({payload: payload});
        return sent;
    }

    it("sends XML unchanged on the wire", async function() {
        const xml = '<message type="reading">\n<value>12.4</value>\n</message>';
        assert.strictEqual(await send(xml), xml);
    });
    it("does not double-encode an existing JSON string", async function() {
        const json = '{"voltage":12.4}';
        assert.strictEqual(await send(json), json);
    });
    it("continues to serialize objects as JSON", async function() {
        assert.strictEqual(await send({voltage: 12.4}), '{"voltage":12.4}');
    });
    it("continues to serialize arrays as JSON", async function() {
        assert.strictEqual(await send([1, 2]), "[1,2]");
    });
});
