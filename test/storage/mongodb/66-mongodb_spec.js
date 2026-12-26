const assert = require("assert");
const helper = require("node-red-node-test-helper");
const proxyquire = require("proxyquire");
const sinon = require("sinon");

// A fake of the parts of the mongodb 3.x driver that the node uses, so no server
// (or driver install) is needed. It does not check behaviour of the real driver.
let connections;  // pending MongoClient.connect calls: {url, callback}
function FakeObjectID(id) { this.id = id; }
FakeObjectID.isValid = id => /^[0-9a-f]{24}$/.test(id);

const mongodbNode = proxyquire("../../../storage/mongodb/66-mongodb.js", {
    mongodb: {
        "@noCallThru": true,
        ObjectID: FakeObjectID,
        MongoClient: { connect: (url, callback) => connections.push({url, callback}) }
    }
});

helper.init(require.resolve("node-red"));

// A collection whose methods succeed by default
function fakeCollection() {
    const done = result => sinon.spy((...args) => args[args.length - 1](null, result));
    const cursor = { toArray: sinon.spy(cb => cb(null, [{a:1}])) };
    ["project", "sort", "limit", "skip"].forEach(name => { cursor[name] = sinon.spy(() => cursor); });
    return {
        cursor: cursor,
        find: sinon.spy(() => cursor),
        save: done({}),
        insert: done({}),
        update: done({}),
        remove: done({}),
        count: done(3),
        aggregate: done(cursor)
    };
}

describe("mongodb node", function() {
    let collections, db, client;

    beforeEach(function(done) {
        connections = [];
        collections = {};
        db = { collection: sinon.spy(name => collections[name] || (collections[name] = fakeCollection())) };
        client = { db: () => db, close: sinon.spy() };
        helper.startServer(done);
    });

    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
        sinon.restore();
    });

    const tick = () => new Promise(resolve => setImmediate(resolve));
    const config = extra => Object.assign({id:"db", type:"mongodb", topology:"direct",
        hostname:"db.example", port:27017, db:"test"}, extra);

    async function load(type, props, connect = true) {
        await helper.load(mongodbNode, [
            config(),
            Object.assign({id:"n", type:type, mongodb:"db", collection:"things", wires:[["out"]]}, props),
            {id:"out", type:"helper"}
        ]);
        const node = helper.getNode("n");
        const received = [];
        helper.getNode("out").on("input", msg => received.push(msg));
        if (connect) { connections[0].callback(null, client); }
        return {
            node: node,
            received: received,
            send: async msg => { node.receive(msg); await tick(); await tick(); }
        };
    }

    const lastStatus = node => node.status.thisValues
        .map((self, i) => self === node ? node.status.args[i][0] : null)
        .filter(Boolean).pop();

    const errorsFrom = node => node.error.thisValues
        .map((self, i) => self === node ? node.error.args[i] : null)
        .filter(Boolean);

    describe("connection URL", function() {
        async function url(props, credentials) {
            await helper.load(mongodbNode, [config(props)], credentials ? {db:credentials} : {});
            return helper.getNode("db").url;
        }

        it("leaves the URL unchanged without credentials", async function() {
            assert.strictEqual(await url(), "mongodb://db.example:27017/test");
        });

        it("encodes @ in the username and password", async function() {
            assert.strictEqual(await url({}, {user:"a@b", password:"123@ab"}),
                "mongodb://a%40b:123%40ab@db.example:27017/test");
        });

        it("falls back to user and password in the node properties", async function() {
            assert.strictEqual(await url({user:"u", password:"p"}), "mongodb://u:p@db.example:27017/test");
        });

        it("allows a user without a password", async function() {
            assert.strictEqual(await url({user:"u"}), "mongodb://u:@db.example:27017/test");
        });

        it("omits the port for a cluster", async function() {
            assert.strictEqual(await url({topology:"cluster"}), "mongodb://db.example/test");
        });

        it("uses mongodb+srv for a DNS cluster", async function() {
            assert.strictEqual(await url({topology:"dnscluster"}), "mongodb+srv://db.example/test");
        });

        it("appends the connect options", async function() {
            assert.strictEqual(await url({connectOptions:"tls=true&w=1"}),
                "mongodb://db.example:27017/test?tls=true&w=1");
        });
    });

    ["mongodb in", "mongodb out"].forEach(function(type) {
        describe(type + " connection", function() {
            it("connects with the config URL and shows a green status", async function() {
                const {node} = await load(type);
                assert.strictEqual(connections[0].url, "mongodb://db.example:27017/test");
                assert.strictEqual(lastStatus(node).fill, "green");
            });

            it("retries after 10s and reports only the first error", async function() {
                const {node} = await load(type, {}, false);
                const clock = sinon.useFakeTimers({toFake:["setTimeout", "clearTimeout"]});
                connections[0].callback(new Error("refused"));
                assert.strictEqual(lastStatus(node).fill, "red");
                clock.tick(9999);
                assert.strictEqual(connections.length, 1);
                clock.tick(1);
                assert.strictEqual(connections.length, 2);
                connections[1].callback(new Error("refused"));
                assert.strictEqual(errorsFrom(node).length, 1);
                clock.tick(10000);
                connections[2].callback(null, client);
                assert.strictEqual(lastStatus(node).fill, "green");
                clock.restore();
            });

            it("closes the client when unloaded", async function() {
                await load(type);
                await helper.unload();
                assert.strictEqual(client.close.callCount, 1);
            });

            it("does not connect without a config node", async function() {
                await helper.load(mongodbNode, [{id:"n", type:type, mongodb:"missing"}]);
                assert.strictEqual(connections.length, 0);
                assert.strictEqual(errorsFrom(helper.getNode("n")).length, 1);
            });
        });
    });

    describe("mongodb out", function() {
        ["store", "insert"].forEach(function(operation) {
            const method = operation === "store" ? "save" : "insert";

            it(operation + " writes the whole msg", async function() {
                const {send} = await load("mongodb out", {operation});
                await send({payload:"x", collection:"ignored", _topic:"t"});
                const doc = collections.things[method].firstCall.args[0];
                assert.strictEqual(doc.payload, "x");
                assert.ok(!("collection" in doc));
                assert.ok(!("_topic" in doc));
            });

            it(operation + " can write only the payload, wrapping non-objects and copying _id", async function() {
                const {send} = await load("mongodb out", {operation, payonly:true});
                await send({_id:"abc", payload:5});
                assert.deepStrictEqual(collections.things[method].firstCall.args[0], {payload:5, _id:"abc"});
            });

            it(operation + " reports a driver error", async function() {
                const {node, send} = await load("mongodb out", {operation});
                const failure = new Error("write failed");
                db.collection("things")[method] = (doc, cb) => cb(failure);
                await send({payload:1});
                assert.strictEqual(errorsFrom(node)[0][0], failure);
            });
        });

        it("update passes the query, payload and options, converting a valid _id", async function() {
            const {send} = await load("mongodb out", {operation:"update", upsert:true, multi:true});
            const id = "0123456789abcdef01234567";
            await send({query:{_id:id}, payload:{$set:{a:1}}});
            const [query, payload, options] = collections.things.update.firstCall.args;
            assert.ok(query._id instanceof FakeObjectID);
            assert.strictEqual(query._id.id, id);
            assert.deepStrictEqual(payload, {$set:{a:1}});
            assert.deepStrictEqual(options, {upsert:true, multi:true});
        });

        it("QUIRK: update without msg.query errors instead of using {}", async function() {
            const {node, send} = await load("mongodb out", {operation:"update"});
            await send({payload:{a:1}});
            assert.strictEqual(collections.things.update.callCount, 0);
            assert.strictEqual(errorsFrom(node).length, 1);
        });

        it("delete removes using the payload as the filter", async function() {
            const {send} = await load("mongodb out", {operation:"delete"});
            await send({payload:{a:1}});
            assert.deepStrictEqual(collections.things.remove.firstCall.args[0], {a:1});
        });

        it("takes the collection from msg.collection if none is configured", async function() {
            const {send} = await load("mongodb out", {operation:"insert", collection:""});
            await send({collection:"one", payload:1});
            await send({collection:"two", payload:2});
            assert.strictEqual(collections.one.insert.callCount, 1);
            assert.strictEqual(collections.two.insert.callCount, 1);
        });

        it("reports an error when there is no collection", async function() {
            const {node, send} = await load("mongodb out", {operation:"insert", collection:""});
            await send({payload:1});
            assert.strictEqual(errorsFrom(node).length, 1);
            assert.strictEqual(db.collection.callCount, 0);
        });
    });

    describe("mongodb in", function() {
        it("find is the default, sends the results and removes the query properties", async function() {
            const {send, received} = await load("mongodb in");
            await send({payload:{a:1}, projection:{a:1}, sort:{a:-1}, limit:"5", skip:"2"});
            const things = collections.things;
            assert.deepStrictEqual(things.find.firstCall.args[0], {a:1});
            assert.deepStrictEqual(things.cursor.project.firstCall.args[0], {a:1});
            assert.deepStrictEqual(things.cursor.sort.firstCall.args[0], {a:-1});
            assert.strictEqual(things.cursor.limit.firstCall.args[0], 5);
            assert.strictEqual(things.cursor.skip.firstCall.args[0], 2);
            assert.deepStrictEqual(received[0].payload, [{a:1}]);
            ["projection", "sort", "limit", "skip"].forEach(key => assert.ok(!(key in received[0]), key));
        });

        it("find defaults limit and skip to 0 and replaces a non-object selector", async function() {
            const {send} = await load("mongodb in");
            await send({payload:"not a selector"});
            assert.deepStrictEqual(collections.things.find.firstCall.args[0], {});
            assert.strictEqual(collections.things.cursor.limit.firstCall.args[0], 0);
            assert.strictEqual(collections.things.cursor.skip.firstCall.args[0], 0);
        });

        it("count sends the number of matches", async function() {
            const {send, received} = await load("mongodb in", {operation:"count"});
            await send({payload:{a:1}});
            assert.deepStrictEqual(collections.things.count.firstCall.args[0], {a:1});
            assert.strictEqual(received[0].payload, 3);
        });

        it("aggregate runs the pipeline and sends the documents", async function() {
            const {send, received} = await load("mongodb in", {operation:"aggregate"});
            await send({payload:[{$match:{a:1}}]});
            assert.deepStrictEqual(collections.things.aggregate.firstCall.args[0], [{$match:{a:1}}]);
            assert.deepStrictEqual(received[0].payload, [{a:1}]);
        });

        it("aggregate uses an empty pipeline if the payload is not an array", async function() {
            const {send} = await load("mongodb in", {operation:"aggregate"});
            await send({payload:"x"});
            assert.deepStrictEqual(collections.things.aggregate.firstCall.args[0], []);
        });

        const fail = cb => cb(new Error("bad query"));
        const failures = {
            find: things => { things.cursor.toArray = fail; },
            count: things => { things.count = (selector, cb) => fail(cb); },
            aggregate: things => { things.aggregate = (pipeline, cb) => fail(cb); },
            "aggregate cursor": things => { things.cursor.toArray = fail; }
        };
        Object.keys(failures).forEach(function(name) {
            it(name + ": reports an error with the msg, and sends nothing", async function() {
                const {node, send, received} = await load("mongodb in", {operation:name.split(" ")[0]});
                failures[name](db.collection("things"));
                const msg = {payload:{}};
                await send(msg);
                const errors = errorsFrom(node);
                assert.strictEqual(errors.length, 1);
                assert.strictEqual(errors[0][0].message, "bad query");
                assert.strictEqual(errors[0][1], msg);
                assert.strictEqual(received.length, 0);
            });
        });

        it("takes the collection from msg.collection if none is configured", async function() {
            const {send} = await load("mongodb in", {collection:""});
            await send({collection:"other", payload:{}});
            assert.strictEqual(collections.other.find.callCount, 1);
        });

        it("reports an error when there is no collection", async function() {
            const {node, send, received} = await load("mongodb in", {collection:""});
            await send({payload:{}});
            assert.strictEqual(errorsFrom(node).length, 1);
            assert.strictEqual(received.length, 0);
        });
    });
});
