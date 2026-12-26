var assert = require("assert");
var helper = require("node-red-node-test-helper");
var proxyquire = require("proxyquire");
var mongodb = proxyquire("../../../storage/mongodb/66-mongodb.js", {
    mongodb: { "@noCallThru": true }
});

describe("mongodb connection URL", function() {
    var flow;

    beforeEach(function(done) {
        flow = [{ id: "db", type: "mongodb", topology: "direct",
            hostname: "db.example", port: 27017, db: "test" }];
        helper.startServer(done);
    });

    afterEach(function(done) {
        helper.unload().then(function() { helper.stopServer(done); });
    });

    it("leaves the URL unchanged without credentials", async function() {
        await helper.load(mongodb, flow);
        assert.strictEqual(helper.getNode("db").url, "mongodb://db.example:27017/test");
    });

    it("encodes @ in the username and password", async function() {
        await helper.load(mongodb, flow, { db: { user: "a@b", password: "123@ab" } });
        assert.strictEqual(helper.getNode("db").url, "mongodb://a%40b:123%40ab@db.example:27017/test");
    });
});
