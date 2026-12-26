const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const helper = require("node-red-node-test-helper");
const sqliteNode = require("../../../storage/sqlite/sqlite.js");

helper.init(require.resolve("node-red"));

describe("sqlite node", function() {
    let dir;
    beforeEach(function(done) { dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-sqlite-")); helper.startServer(done); });
    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
        // sqlite3 finishes closing after the node says it has closed, so Windows may still hold the file for a moment
        fs.rmSync(dir, {recursive:true, force:true, maxRetries:20, retryDelay:50});
    });

    // Send msg to a sqlite node and resolve with what came out:
    // {payload, msg} on output, {error, err, msg} on node.error, or {none:true} if nothing happened within `wait` ms
    function exchange(node, out, msg, wait) {
        return new Promise(resolve => {
            let timer;
            const onInput = m => finish({payload:m.payload, msg:m});
            const onError = call => finish({error:String(call.firstArg.message || call.firstArg), err:call.firstArg, msg:call.args[1]});
            function finish(result) {
                clearTimeout(timer);
                out.removeListener("input", onInput);
                node.removeListener("call:error", onError);
                resolve(result);
            }
            out.on("input", onInput);
            node.on("call:error", onError);
            if (wait) { timer = setTimeout(() => finish({none:true}), wait); }
            node.receive(msg);
        });
    }

    async function load(opts = {}) {
        const flow = [
            {id:"db", type:"sqlitedb", db:opts.db || path.join(dir, "test.db"), mode:opts.mode || "RWC", ext:opts.ext},
            {id:"n", type:"sqlite", mydb:"db", sqlquery:opts.sqlquery || "msg.topic", sql:opts.sql || "", wires:[["out"]]},
            {id:"out", type:"helper"}
        ];
        await helper.load(sqliteNode, flow);
        // wait for the database to open (or fail): closing sqlite3 while it is still opening leaves the file open
        const config = helper.getNode("db");
        if (!config.log.called && !config.error.called) {
            await new Promise(resolve => { config.once("call:log", resolve); config.once("call:error", resolve); });
        }
        const node = helper.getNode("n");
        const out = helper.getNode("out");
        // resolves with {payload} or {error}
        const send = function(msg) {
            return exchange(node, out, msg).then(r => r.error === undefined ? {payload:r.payload} : {error:r.error});
        };
        // resolves with the full exchange() result
        send.full = (msg, wait) => exchange(node, out, msg, wait);
        send.node = node;
        return send;
    }
    async function run(send, sql, params) {
        const result = await send({topic:sql, payload:params});
        assert.strictEqual(result.error, undefined);
        return result.payload;
    }

    it("returns rows as plain objects", async function() {
        const send = await load();
        await run(send, "CREATE TABLE t(a INTEGER, b TEXT)");
        await run(send, "INSERT INTO t VALUES (1,'x')");
        const rows = await run(send, "SELECT * FROM t");
        assert.deepStrictEqual(rows, [{a:1, b:"x"}]);
        assert.strictEqual(Object.getPrototypeOf(rows[0]), Object.prototype);
    });

    it("binds a payload array to $ parameters, skipping quoted text", async function() {
        const send = await load();
        let rows = await run(send, "SELECT $b AS b, $a AS a, $b AS again, '$' AS q -- $\n", ["one", "two"]);
        // the '$' in quotes and comments changes the count, so nothing is bound
        assert.deepStrictEqual(rows, [{b:null, a:null, again:null, q:"$"}]);
        rows = await run(send, "SELECT $b AS b, $a AS a", ["one", "two"]);
        assert.deepStrictEqual(rows, [{b:"one", a:"two"}]);
    });

    it("binds integers, floats, booleans, null and blobs", async function() {
        const send = await load();
        await run(send, "CREATE TABLE t(a TEXT, b TEXT, c, d, e)");
        await run(send, "INSERT INTO t VALUES ($a,$b,$c,$d,$e)", [1, 1.5, true, null, Buffer.from("hi")]);
        const rows = await run(send, "SELECT a, b, c, d, e, typeof(c) AS tc FROM t");
        assert.deepStrictEqual(rows, [{a:"1", b:"1.5", c:1, d:null, e:Buffer.from("hi"), tc:"integer"}]);
    });

    it("returns large integers as numbers", async function() {
        const send = await load();
        const rows = await run(send, "SELECT 9223372036854775807 AS n");
        assert.strictEqual(rows[0].n, 9223372036854775807);
    });

    it("leaves foreign keys off and allows double quoted strings", async function() {
        const send = await load();
        await run(send, "CREATE TABLE p(id INTEGER PRIMARY KEY)");
        await run(send, "CREATE TABLE c(p REFERENCES p(id))");
        await run(send, "INSERT INTO c VALUES (99)");
        assert.deepStrictEqual(await run(send, 'SELECT "hello" AS h'), [{h:"hello"}]);
    });

    it("runs several statements in batch mode", async function() {
        const send = await load({sqlquery:"batch"});
        const result = await send({topic:"CREATE TABLE t(a); INSERT INTO t VALUES (1); INSERT INTO t VALUES (2);"});
        assert.deepStrictEqual(result, {payload:[]});
    });

    it("runs a fixed statement", async function() {
        const send = await load({sqlquery:"fixed", sql:"SELECT 1 AS one"});
        assert.deepStrictEqual(await send({}), {payload:[{one:1}]});
    });

    it("runs a prepared statement with named and array params", async function() {
        const send = await load({sqlquery:"prepared", sql:"SELECT $id AS id, $name AS name"});
        assert.deepStrictEqual(await send({params:{$id:1, $name:"x"}}), {payload:[{id:1, name:"x"}]});
        assert.deepStrictEqual(await send({params:{$id:2}}), {payload:[{id:2, name:null}]});
        assert.deepStrictEqual(await send({params:[3, "y"]}), {payload:[{id:3, name:"y"}]});
        assert.match((await send({params:{id:1}})).error, /SQLITE_RANGE/);
        assert.match((await send({params:[1, 2, 3]})).error, /SQLITE_RANGE/);
    });

    it("honours numbered parameters", async function() {
        const send = await load({sqlquery:"prepared", sql:"SELECT ?2 AS a, ?1 AS b"});
        assert.deepStrictEqual(await send({params:[1, 2]}), {payload:[{a:2, b:1}]});
        assert.deepStrictEqual(await send({params:{1:3, 2:4}}), {payload:[{a:4, b:3}]});
    });

    it("reports SQL errors with the SQLite code", async function() {
        const send = await load();
        assert.strictEqual((await send({topic:"SELECT * FROM nope"})).error, "SQLITE_ERROR: no such table: nope");
        await run(send, "CREATE TABLE t(a UNIQUE)");
        await run(send, "INSERT INTO t VALUES (1)");
        assert.match((await send({topic:"INSERT INTO t VALUES (1)"})).error, /^SQLITE_CONSTRAINT: UNIQUE/);
    });

    it("reports an error for an empty statement", async function() {
        const send = await load();
        assert.ok((await send({topic:"-- nothing"})).error);
    });

    it("does not create a missing database in RW mode", async function() {
        const db = path.join(dir, "missing.db");
        await load({db:db, mode:"RW"});
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.strictEqual(fs.existsSync(db), false);
    });

    it("rejects writes in RO mode", async function() {
        const db = path.join(dir, "ro.db");
        fs.writeFileSync(db, "");
        const send = await load({db:db, mode:"RO"});
        assert.match((await send({topic:"CREATE TABLE t(a)"})).error, /^SQLITE_READONLY/);
    });

    // The tests below pin down more of the current (sqlite3 module) behaviour, so a change of
    // driver can be checked against it. Tests marked QUIRK record behaviour that is probably
    // not intended: a new driver may change it, but that should be a deliberate decision.

    describe("msg.topic mode", function() {
        it("keeps the other msg properties and leaves msg.topic alone", async function() {
            const send = await load();
            const result = await send.full({topic:"SELECT 1 AS one", payload:"x", extra:{a:1}});
            assert.deepStrictEqual(result.payload, [{one:1}]);
            assert.strictEqual(result.msg.topic, "SELECT 1 AS one");
            assert.deepStrictEqual(result.msg.extra, {a:1});
        });

        it("returns an empty array for INSERT, UPDATE and DELETE", async function() {
            const send = await load();
            await run(send, "CREATE TABLE t(a)");
            assert.deepStrictEqual(await run(send, "INSERT INTO t VALUES (1)"), []);
            assert.deepStrictEqual(await run(send, "UPDATE t SET a = 2"), []);
            assert.deepStrictEqual(await run(send, "SELECT a FROM t"), [{a:2}]);
            assert.deepStrictEqual(await run(send, "DELETE FROM t"), []);
            assert.deepStrictEqual(await run(send, "SELECT a FROM t"), []);
        });

        it("returns the rows of INSERT ... RETURNING", async function() {
            const send = await load();
            await run(send, "CREATE TABLE t(a)");
            assert.deepStrictEqual(await run(send, "INSERT INTO t VALUES (7) RETURNING a"), [{a:7}]);
        });

        it("QUIRK: runs only the first of several statements, without an error", async function() {
            const send = await load();
            assert.deepStrictEqual(await run(send, "CREATE TABLE t(a); INSERT INTO t VALUES (1)"), []);
            assert.deepStrictEqual(await run(send, "SELECT a FROM t"), []);
        });

        it("binds nothing when the payload is not an array", async function() {
            const send = await load();
            assert.deepStrictEqual(await run(send, "SELECT $a AS a", {$a:1}), [{a:null}]);
            assert.deepStrictEqual(await run(send, "SELECT $a AS a", "1"), [{a:null}]);
        });

        it("QUIRK: never binds ? placeholders, as the payload length must match the number of $", async function() {
            const send = await load();
            assert.deepStrictEqual(await run(send, "SELECT ? AS a", [1]), [{a:null}]);
        });

        it("does nothing for an empty topic", async function() {
            const send = await load();
            assert.deepStrictEqual(await send.full({topic:""}, 300), {none:true});
        });

        it("reports an error and sets a red status when the topic is not a string", async function() {
            const send = await load();
            const result = await send.full({topic:42});
            assert.strictEqual(result.error, "msg.topic : the query is not defined as a string");
            assert.deepStrictEqual(send.node.status.lastCall.args[0], {fill:"red", shape:"dot", text:"msg.topic error"});
        });

        it("reports SQLITE_MISUSE for a query of only whitespace", async function() {
            const send = await load();
            assert.strictEqual((await send({topic:"   "})).error, "SQLITE_MISUSE: not an error");
        });

        it("reports errors with code and errno, and passes the msg on for a catch node", async function() {
            const send = await load();
            const result = await send.full({topic:"SELECT * FROM nope", marker:1});
            assert.strictEqual(result.err.code, "SQLITE_ERROR");
            assert.strictEqual(result.err.errno, 1);
            assert.strictEqual(result.msg.marker, 1);
        });

        // sqlite3 runs queries in parallel, so replies can come back in any order (seen: 0,4,1,3,2).
        // A driver that keeps the order would be an acceptable change.
        it("answers every message, though not always in order", async function() {
            const send = await load();
            const out = helper.getNode("out");
            const got = [];
            await new Promise(resolve => {
                out.on("input", m => { got.push(m.payload[0].n); if (got.length === 5) { resolve(); } });
                for (let i = 0; i < 5; i++) { send.node.receive({topic:"SELECT " + i + " AS n"}); }
            });
            assert.deepStrictEqual(got.sort(), [0, 1, 2, 3, 4]);
        });

        it("keeps a transaction open across messages", async function() {
            const send = await load();
            await run(send, "CREATE TABLE t(a)");
            await run(send, "BEGIN");
            await run(send, "INSERT INTO t VALUES (1)");
            await run(send, "ROLLBACK");
            assert.deepStrictEqual(await run(send, "SELECT a FROM t"), []);
        });
    });

    describe("binding and returned values", function() {
        it("binds whole numbers outside 32 bits as REAL", async function() {
            const send = await load();
            await run(send, "CREATE TABLE t(a TEXT)");
            await run(send, "INSERT INTO t VALUES ($a)", [3000000000]);
            assert.deepStrictEqual(await run(send, "SELECT a FROM t"), [{a:"3000000000.0"}]);
            assert.deepStrictEqual(await run(send, "SELECT typeof($a) AS t", [2147483647]), [{t:"integer"}]);
            assert.deepStrictEqual(await run(send, "SELECT typeof($a) AS t", [-2147483648]), [{t:"integer"}]);
            assert.deepStrictEqual(await run(send, "SELECT typeof($a) AS t", [2147483648]), [{t:"real"}]);
        });

        it("binds a Date as epoch milliseconds", async function() {
            const send = await load();
            await run(send, "CREATE TABLE t(a)");
            await run(send, "INSERT INTO t VALUES ($a)", [new Date(1700000000000)]);
            assert.deepStrictEqual(await run(send, "SELECT a, typeof(a) AS t FROM t"), [{a:1700000000000, t:"real"}]);
        });

        it("binds objects and arrays as their string form", async function() {
            const send = await load();
            assert.deepStrictEqual(await run(send, "SELECT $a AS a", [{x:1}]), [{a:"[object Object]"}]);
        });

        it("binds undefined, NaN and BigInt as NULL, and keeps Infinity", async function() {
            const send = await load();
            const rows = await run(send, "SELECT $a AS a, $b AS b, $c AS c, $d AS d", [undefined, NaN, Infinity, 10n]);
            assert.deepStrictEqual(rows, [{a:null, b:null, c:Infinity, d:null}]);
        });

        it("returns REAL, TEXT and NULL columns as JS values", async function() {
            const send = await load();
            const rows = await run(send, "SELECT 1.5 AS f, 2.0 AS g, 'héllo ✓' AS s, NULL AS n");
            assert.deepStrictEqual(rows, [{f:1.5, g:2, s:"héllo ✓", n:null}]);
        });

        it("keeps the last of duplicate column names", async function() {
            const send = await load();
            assert.deepStrictEqual(await run(send, "SELECT 1 AS a, 2 AS a"), [{a:2}]);
        });

        it("returns a BLOB column as a Buffer", async function() {
            const send = await load();
            const rows = await run(send, "SELECT x'00ff' AS b");
            assert.ok(Buffer.isBuffer(rows[0].b));
            assert.deepStrictEqual([...rows[0].b], [0, 255]);
        });
    });

    describe("batch mode", function() {
        it("returns an empty array even for a SELECT", async function() {
            const send = await load({sqlquery:"batch"});
            assert.deepStrictEqual(await send({topic:"SELECT 1"}), {payload:[]});
        });

        it("stops at the first error, keeping what ran before it", async function() {
            const send = await load({sqlquery:"batch"});
            const result = await send({topic:"CREATE TABLE a(x); SELECT * FROM nope; CREATE TABLE b(x);"});
            assert.strictEqual(result.error, "SQLITE_ERROR: no such table: nope");
            const tables = await send({topic:"SELECT 1 FROM a"});
            assert.deepStrictEqual(tables, {payload:[]});
            assert.match((await send({topic:"SELECT 1 FROM b"})).error, /no such table: b/);
        });

        it("ignores the payload", async function() {
            const send = await load({sqlquery:"batch"});
            assert.deepStrictEqual(await send({topic:"CREATE TABLE t(a)", payload:[1]}), {payload:[]});
        });

        it("reports an error and sets a red status when the topic is not a string", async function() {
            const send = await load({sqlquery:"batch"});
            assert.strictEqual((await send({topic:{}})).error, "msg.topic : the query is not defined as string");
            assert.deepStrictEqual(send.node.status.lastCall.args[0], {fill:"red", shape:"dot", text:"msg.topic error"});
        });

        it("does nothing for an empty topic", async function() {
            const send = await load({sqlquery:"batch"});
            assert.deepStrictEqual(await send.full({topic:""}, 300), {none:true});
        });
    });

    describe("fixed statement mode", function() {
        it("ignores msg.topic and msg.payload", async function() {
            const send = await load({sqlquery:"fixed", sql:"SELECT $a AS a"});
            assert.deepStrictEqual(await send({topic:"SELECT 2 AS b", payload:[1]}), {payload:[{a:null}]});
        });

        it("does nothing when no statement is set", async function() {
            const send = await load({sqlquery:"fixed", sql:""});
            assert.deepStrictEqual(await send.full({}, 300), {none:true});
        });
    });

    describe("prepared statement mode", function() {
        it("binds :name and @name parameters", async function() {
            const send = await load({sqlquery:"prepared", sql:"SELECT :a AS a, @b AS b"});
            assert.deepStrictEqual(await send({params:{":a":1, "@b":2}}), {payload:[{a:1, b:2}]});
        });

        it("binds values in params the same way as payload arrays", async function() {
            const send = await load({sqlquery:"prepared", sql:"SELECT $a AS a, $b AS b, $c AS c"});
            assert.deepStrictEqual(await send({params:{$a:true, $b:new Date(5), $c:{x:1}}}),
                {payload:[{a:1, b:5, c:"[object Object]"}]});
        });

        it("ignores msg.topic", async function() {
            const send = await load({sqlquery:"prepared", sql:"SELECT $a AS a"});
            assert.deepStrictEqual(await send({topic:"SELECT 2 AS b", params:{$a:1}}), {payload:[{a:1}]});
        });

        it("runs with nothing bound when msg.params is null", async function() {
            const send = await load({sqlquery:"prepared", sql:"SELECT $a AS a"});
            assert.deepStrictEqual(await send({params:null}), {payload:[{a:null}]});
        });

        it("reports an error and sets a red status when msg.params is missing", async function() {
            const send = await load({sqlquery:"prepared", sql:"SELECT 1"});
            assert.strictEqual((await send({})).error, "msg.params not passed");
            assert.deepStrictEqual(send.node.status.lastCall.args[0], {fill:"red", shape:"dot", text:"msg.params not defined"});
        });

        it("reports an error and sets a red status when msg.params is not an object", async function() {
            const send = await load({sqlquery:"prepared", sql:"SELECT 1"});
            assert.strictEqual((await send({params:"x"})).error, "msg.params not an object");
            assert.deepStrictEqual(send.node.status.lastCall.args[0], {fill:"red", shape:"dot", text:"msg.params not an object"});
        });
    });

    describe("extensions", function() {
        it("refuses msg.extension unless extensions are allowed, and runs nothing", async function() {
            const send = await load();
            await run(send, "CREATE TABLE t(a)");
            const result = await send.full({extension:"nope", topic:"INSERT INTO t VALUES (1)"});
            assert.strictEqual(result.error, "Extensions not allowed");
            assert.deepStrictEqual(await run(send, "SELECT a FROM t"), []);
        });

        it("reports a missing extension and runs nothing", async function() {
            const send = await load({ext:true});
            await run(send, "CREATE TABLE t(a)");
            const result = await send.full({extension:path.join(dir, "no-such-extension"), topic:"INSERT INTO t VALUES (1)"});
            assert.ok(result.error);
            assert.deepStrictEqual(await run(send, "SELECT a FROM t"), []);
        });
    });

    describe("database connection", function() {
        it("shows the mode in a green status", async function() {
            const send = await load({mode:"RWC"});
            assert.deepStrictEqual(send.node.status.lastCall.args[0], {fill:"green", shape:"dot", text:"RWC"});
        });

        it("reports a missing configuration node", async function() {
            await helper.load(sqliteNode, [{id:"n", type:"sqlite", mydb:"nope", sqlquery:"msg.topic", wires:[]}]);
            const node = helper.getNode("n");
            assert.ok(node.error.calledWith("Sqlite database not configured"));
        });

        it("creates a missing database in RWC mode", async function() {
            const db = path.join(dir, "new.db");
            const send = await load({db:db});
            await run(send, "CREATE TABLE t(a)");
            assert.strictEqual(fs.existsSync(db), true);
        });

        it("logs an error on the config node when the database cannot be opened", async function() {
            const db = path.join(dir, "missing.db");
            await load({db:db, mode:"RW"});
            const config = helper.getNode("db");
            if (!config.error.called) { await new Promise(resolve => config.once("call:error", resolve)); }
            assert.strictEqual(config.error.firstCall.args[0], "failed to open " + db);
        });

        it("QUIRK: drops a query on a database that failed to open, without an error", async function() {
            const send = await load({db:path.join(dir, "missing.db"), mode:"RW"});
            assert.deepStrictEqual(await send.full({topic:"SELECT 1"}, 300), {none:true});
        });

        it("does not create a missing database in RO mode", async function() {
            const db = path.join(dir, "missing.db");
            await load({db:db, mode:"RO"});
            await new Promise(resolve => setTimeout(resolve, 200));
            assert.strictEqual(fs.existsSync(db), false);
        });

        it("supports an in-memory database", async function() {
            const send = await load({db:":memory:"});
            await run(send, "CREATE TABLE t(a)");
            assert.deepStrictEqual(await run(send, "SELECT count(*) AS n FROM t"), [{n:0}]);
        });

        it("shares one connection between the nodes that use the same config", async function() {
            await helper.load(sqliteNode, [
                {id:"db", type:"sqlitedb", db:":memory:", mode:"RWC"},
                {id:"n1", type:"sqlite", mydb:"db", sqlquery:"msg.topic", wires:[["out"]]},
                {id:"n2", type:"sqlite", mydb:"db", sqlquery:"msg.topic", wires:[["out"]]},
                {id:"out", type:"helper"}
            ]);
            const out = helper.getNode("out");
            assert.deepStrictEqual((await exchange(helper.getNode("n1"), out, {topic:"CREATE TABLE t(a)"})).payload, []);
            assert.deepStrictEqual((await exchange(helper.getNode("n2"), out, {topic:"SELECT * FROM t"})).payload, []);
        });

        it("waits about a second for a locked database before reporting SQLITE_BUSY", async function() {
            this.timeout(10000);
            const db = path.join(dir, "busy.db");
            await helper.load(sqliteNode, [
                {id:"db1", type:"sqlitedb", db:db, mode:"RWC"},
                {id:"db2", type:"sqlitedb", db:db, mode:"RWC"},
                {id:"n1", type:"sqlite", mydb:"db1", sqlquery:"msg.topic", wires:[["out"]]},
                {id:"n2", type:"sqlite", mydb:"db2", sqlquery:"msg.topic", wires:[["out"]]},
                {id:"out", type:"helper"}
            ]);
            const out = helper.getNode("out");
            const n1 = helper.getNode("n1");
            await exchange(n1, out, {topic:"CREATE TABLE t(a)"});
            await exchange(n1, out, {topic:"BEGIN EXCLUSIVE"});
            const start = Date.now();
            const result = await exchange(helper.getNode("n2"), out, {topic:"SELECT * FROM t"});
            const waited = Date.now() - start;
            await exchange(n1, out, {topic:"COMMIT"});
            assert.match(result.error, /^SQLITE_BUSY/);
            assert.ok(waited >= 800 && waited < 3000, "waited " + waited + "ms");
        });

        it("closes the database on redeploy so the file can be deleted", async function() {
            const db = path.join(dir, "close.db");
            const send = await load({db:db});
            await run(send, "CREATE TABLE t(a)");
            await helper.unload();
            await new Promise(resolve => setTimeout(resolve, 100));
            fs.unlinkSync(db);
        });
    });
});
