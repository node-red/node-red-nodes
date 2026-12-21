var assert = require("assert");
var fs = require("fs");
var os = require("os");
var path = require("path");
var helper = require("node-red-node-test-helper");
var sqliteNode = require("../../../storage/sqlite/sqlite.js");

helper.init(require.resolve("node-red"));

describe("sqlite node", function() {
    var dir;
    beforeEach(function(done) { dir = fs.mkdtempSync(path.join(os.tmpdir(), "nr-sqlite-")); helper.startServer(done); });
    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
        fs.rmSync(dir, {recursive:true, force:true});
    });

    async function load(opts = {}) {
        var flow = [
            {id:"db", type:"sqlitedb", db:opts.db || path.join(dir, "test.db"), mode:opts.mode || "RWC"},
            {id:"n", type:"sqlite", mydb:"db", sqlquery:opts.sqlquery || "msg.topic", sql:opts.sql || "", wires:[["out"]]},
            {id:"out", type:"helper"}
        ];
        await helper.load(sqliteNode, flow);
        var node = helper.getNode("n");
        // resolves with {payload} or {error}
        return function(msg) {
            return new Promise(resolve => {
                var out = helper.getNode("out");
                var onInput = m => finish({payload:m.payload});
                var onError = call => finish({error:String(call.firstArg.message || call.firstArg)});
                function finish(result) { out.removeListener("input", onInput); node.removeListener("call:error", onError); resolve(result); }
                out.on("input", onInput);
                node.on("call:error", onError);
                node.receive(msg);
            });
        };
    }
    async function run(send, sql, params) {
        var result = await send({topic:sql, payload:params});
        assert.strictEqual(result.error, undefined);
        return result.payload;
    }

    it("returns rows as plain objects", async function() {
        var send = await load();
        await run(send, "CREATE TABLE t(a INTEGER, b TEXT)");
        await run(send, "INSERT INTO t VALUES (1,'x')");
        var rows = await run(send, "SELECT * FROM t");
        assert.deepStrictEqual(rows, [{a:1, b:"x"}]);
        assert.strictEqual(Object.getPrototypeOf(rows[0]), Object.prototype);
    });

    it("binds a payload array to $ parameters, skipping quoted text", async function() {
        var send = await load();
        var rows = await run(send, "SELECT $b AS b, $a AS a, $b AS again, '$' AS q -- $\n", ["one", "two"]);
        // the '$' in quotes and comments changes the count, so nothing is bound
        assert.deepStrictEqual(rows, [{b:null, a:null, again:null, q:"$"}]);
        rows = await run(send, "SELECT $b AS b, $a AS a", ["one", "two"]);
        assert.deepStrictEqual(rows, [{b:"one", a:"two"}]);
    });

    it("binds integers, floats, booleans, null and blobs", async function() {
        var send = await load();
        await run(send, "CREATE TABLE t(a TEXT, b TEXT, c, d, e)");
        await run(send, "INSERT INTO t VALUES ($a,$b,$c,$d,$e)", [1, 1.5, true, null, Buffer.from("hi")]);
        var rows = await run(send, "SELECT a, b, c, d, e, typeof(c) AS tc FROM t");
        assert.deepStrictEqual(rows, [{a:"1", b:"1.5", c:1, d:null, e:Buffer.from("hi"), tc:"integer"}]);
    });

    it("returns large integers as numbers", async function() {
        var send = await load();
        var rows = await run(send, "SELECT 9223372036854775807 AS n");
        assert.strictEqual(rows[0].n, 9223372036854775807);
    });

    it("leaves foreign keys off and allows double quoted strings", async function() {
        var send = await load();
        await run(send, "CREATE TABLE p(id INTEGER PRIMARY KEY)");
        await run(send, "CREATE TABLE c(p REFERENCES p(id))");
        await run(send, "INSERT INTO c VALUES (99)");
        assert.deepStrictEqual(await run(send, 'SELECT "hello" AS h'), [{h:"hello"}]);
    });

    it("runs several statements in batch mode", async function() {
        var send = await load({sqlquery:"batch"});
        var result = await send({topic:"CREATE TABLE t(a); INSERT INTO t VALUES (1); INSERT INTO t VALUES (2);"});
        assert.deepStrictEqual(result, {payload:[]});
    });

    it("runs a fixed statement", async function() {
        var send = await load({sqlquery:"fixed", sql:"SELECT 1 AS one"});
        assert.deepStrictEqual(await send({}), {payload:[{one:1}]});
    });

    it("runs a prepared statement with named and array params", async function() {
        var send = await load({sqlquery:"prepared", sql:"SELECT $id AS id, $name AS name"});
        assert.deepStrictEqual(await send({params:{$id:1, $name:"x"}}), {payload:[{id:1, name:"x"}]});
        assert.deepStrictEqual(await send({params:{$id:2}}), {payload:[{id:2, name:null}]});
        assert.deepStrictEqual(await send({params:[3, "y"]}), {payload:[{id:3, name:"y"}]});
        assert.match((await send({params:{id:1}})).error, /SQLITE_RANGE/);
        assert.match((await send({params:[1, 2, 3]})).error, /SQLITE_RANGE/);
    });

    it("honours numbered parameters", async function() {
        var send = await load({sqlquery:"prepared", sql:"SELECT ?2 AS a, ?1 AS b"});
        assert.deepStrictEqual(await send({params:[1, 2]}), {payload:[{a:2, b:1}]});
        assert.deepStrictEqual(await send({params:{1:3, 2:4}}), {payload:[{a:4, b:3}]});
    });

    it("reports SQL errors with the SQLite code", async function() {
        var send = await load();
        assert.strictEqual((await send({topic:"SELECT * FROM nope"})).error, "SQLITE_ERROR: no such table: nope");
        await run(send, "CREATE TABLE t(a UNIQUE)");
        await run(send, "INSERT INTO t VALUES (1)");
        assert.match((await send({topic:"INSERT INTO t VALUES (1)"})).error, /^SQLITE_CONSTRAINT: UNIQUE/);
    });

    it("reports an error for an empty statement", async function() {
        var send = await load();
        assert.ok((await send({topic:"-- nothing"})).error);
    });

    it("does not create a missing database in RW mode", async function() {
        var db = path.join(dir, "missing.db");
        await load({db:db, mode:"RW"});
        await new Promise(resolve => setTimeout(resolve, 200));
        assert.strictEqual(fs.existsSync(db), false);
    });

    it("rejects writes in RO mode", async function() {
        var db = path.join(dir, "ro.db");
        fs.writeFileSync(db, "");
        var send = await load({db:db, mode:"RO"});
        assert.match((await send({topic:"CREATE TABLE t(a)"})).error, /^SQLITE_READONLY/);
    });
});
