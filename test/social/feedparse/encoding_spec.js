const assert = require("assert");
const http = require("http");
const helper = require("node-red-node-test-helper");
const feedNode = require("../../../social/feedparser/32-feedparse");

describe("feedparse response encoding", function() {
    this.timeout(5000);
    let server;
    beforeEach(function(done) { helper.startServer(done); });
    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
        if (server) { await new Promise(resolve => server.close(resolve)); }
    });

    async function readFeed(contentType, encoding, title) {
        const xml = '<rss version="2.0"><channel><title>Example</title><link>https://example.invalid</link>' +
            '<description>Example feed</description><item><guid>one</guid><title>' + title +
            '</title><description>' + title + '</description></item></channel></rss>';
        server = http.createServer(function(req, res) {
            res.setHeader("Content-Type", contentType);
            res.end(Buffer.from(xml, encoding));
        });
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        await helper.load(feedNode, [
            {id: "feed", type: "feedparse", url: "http://127.0.0.1:" + server.address().port,
                interval: 15, wires: [["result"]]},
            {id: "result", type: "helper"}
        ]);
        return new Promise(resolve => helper.getNode("result").once("input", resolve));
    }

    it("preserves German characters in the reported ISO-8859-1 feed encoding", async function() {
        const title = "Grüße aus Köln: äöüß";
        const msg = await readFeed("application/rss+xml; charset=ISO-8859-1", "latin1", title);
        assert.strictEqual(msg.article.title, title);
        assert.strictEqual(msg.topic, title);
        assert.strictEqual(msg.payload, title);
    });

    it("accepts a quoted charset parameter with mixed case", async function() {
        const msg = await readFeed('application/rss+xml; Charset="ISO-8859-1"', "latin1", "Überraschung");
        assert.strictEqual(msg.topic, "Überraschung");
    });

    it("continues to decode UTF-8 feeds without a charset", async function() {
        const title = "Grüße — 船";
        const msg = await readFeed("application/rss+xml", "utf8", title);
        assert.strictEqual(msg.topic, title);
    });
});
