/*jshint expr: true*/

var sinon = require('sinon');
var should = require("should");
var proxyquire = require("proxyquire");
var EventEmitter = require('events').EventEmitter
var util = require('util');
var data = require("./data");
var path = require("path");
var helper = require("node-red-node-test-helper");

var currentPB = null;
var pushbulletStub = function() {
    var self = this;
    currentPB = this;

    this.streamEmitter = new EventEmitter();
    this.streamObj = {
        on: function(key, cb){ self.streamEmitter.on(key, cb);},
        setMaxListeners: function(){},
        close: function(){},
        connect: function(){}
    }

    // funcs
    this.me = function(cb){ cb(null, data.me); };
    this.history = function(opts, cb){ cb(null, getPushReply('note')); };
    this.devices = function(){};

    // pushes
    this.note = function(){};
    this.file = function(){};
    this.link = function(){};
    this.list = function(){};
    this.address = function(){};
    this.push = function(){};

    // websocket
    this.stream = function() {
        return this.streamObj;
    };

    // modifiers
    this.deletePush = function(){};
    this.updatePush = function(){};

};

function getReply() {
    return JSON.parse(JSON.stringify(data.base));
}

function getPushReply(name) {
    var r = JSON.parse(JSON.stringify(data.base));
    r.pushes.push(JSON.parse(JSON.stringify(data[name])))
    return r;
}

var pushbulletNode = proxyquire("../../../social/pushbullet/57-pushbullet.js", {
    "pushbullet": function(apikey) {
        currentPB.apikey = apikey;
        return currentPB;
    }
});

helper.init(require.resolve("node-red"));

describe('pushbullet node', function() {
    beforeEach(function(done) {
        currentPB = new pushbulletStub();
        // every API call is a spy, so tests can check what was sent
        ["note", "file", "list", "address", "push", "deletePush", "updatePush"].forEach(name => sinon.spy(currentPB, name));
        sinon.spy(currentPB.streamObj, "close");
        sinon.spy(currentPB.streamObj, "connect");
        helper.startServer(done);
    });

    afterEach(async function() {
        await helper.unload();
        await new Promise(resolve => helper.stopServer(resolve));
        sinon.restore();
    });

    const settle = () => new Promise(resolve => setTimeout(resolve, 20));
    const config = {id:"n1", type:"pushbullet-config"};
    const apikey = {apikey:"invalid"};

    async function loadOut(props, credentials) {
        await helper.load(pushbulletNode, [config, Object.assign({id:"n2", type:"pushbullet", config:"n1"}, props)],
            {n1:apikey, n2:credentials || {deviceid:"id"}});
        const node = helper.getNode("n2");
        return {
            node: node,
            send: async msg => { node.receive(msg); await settle(); }
        };
    }

    async function loadIn(credentials) {
        await helper.load(pushbulletNode, [config,
            {id:"n2", type:"pushbullet in", config:"n1", wires:[["n3"]]},
            {id:"n3", type:"helper"}], {n1:apikey, n2:credentials || {}});
        const received = [];
        helper.getNode("n3").on("input", msg => received.push(msg));
        return {
            node: helper.getNode("n2"),
            received: received,
            emit: async (event, arg) => { currentPB.streamEmitter.emit(event, arg); await settle(); }
        };
    }

    describe('loading and settings', function() {
        it('loads and passes the API key to the library', async function() {
            await loadOut();
            currentPB.apikey.should.equal("invalid");
        });

        it('gets user info', async function() {
            await loadOut();
            const me = await helper.getNode("n1").me;
            me.should.have.property("email", "john.doe@noma.il");
        });

        it('reports a failure to get user info, and does not push', async function() {
            currentPB.me = cb => cb(new Error("no user"));
            const {node, send} = await loadOut({}, {});
            await send({payload:"my note"});
            node.error.calledWith("Unable to push").should.be.true();
            currentPB.note.called.should.be.false();
        });

        it('lists active devices', async function() {
            currentPB.devices = cb => cb(null, Object.assign(getReply(), {devices:data.devices}));
            await loadOut();
            const res = await helper.request().get("/pushbullet/n1/devices").expect(200);
            JSON.parse(res.text).should.have.length(2);
        });

        it('gets the last modified time', async function() {
            currentPB.history = (opts, cb) => cb(null, getPushReply('modified'));
            await loadOut();
            (await helper.getNode("n1").last).should.equal(1234);
        });

        it('uses 0 when there is no history', async function() {
            currentPB.history = (opts, cb) => cb(null, getReply());
            await loadOut();
            (await helper.getNode("n1").last).should.equal(0);
        });
    });

    describe('backward compatibility', function() {
        it('loads a node with a push key and no config node', async function() {
            await helper.load(pushbulletNode, [{id:"n1", type:"pushbullet", chan:"", title:"topic"}],
                {n1:{pushkey:"key", deviceid:"dev"}});
            const node = helper.getNode("n1");
            node.receive({payload:"my note"});
            await settle();
            node.error.calledWith("Pushbullet credentials not set/found.").should.be.true();
        });
    });

    describe('defaults and msg overrides', function() {
        it('pushes a note to the user by default', async function() {
            const {send} = await loadOut({}, {});
            await send({payload:"my note"});
            sinon.assert.calledWith(currentPB.note, "john.doe@noma.il", "Node-RED", "my note");
        });

        it('uses the node settings', async function() {
            const {send} = await loadOut({pushtype:"note", title:"title"});
            await send({payload:"my note", topic:"ignored"});
            sinon.assert.calledWith(currentPB.note, "id", "title", "my note");
        });

        it('uses a channel from the node', async function() {
            const {send} = await loadOut({title:"title", chan:"mychannel"});
            await send({payload:"my note", channel:"ignored"});
            sinon.assert.calledWith(currentPB.note, {channel_tag:"mychannel"}, "title", "my note");
        });

        it('uses a channel from msg', async function() {
            const {send} = await loadOut({title:"title"});
            await send({payload:"my note", channel:"mychannel"});
            sinon.assert.calledWith(currentPB.note, {channel_tag:"mychannel"}, "title", "my note");
        });

        it('prefers the node settings over msg', async function() {
            const {send} = await loadOut({pushtype:"link", title:"title"});
            await send({deviceid:"over1", topic:"over2", pushtype:"note", payload:"payload"});
            sinon.assert.calledWith(currentPB.push, "id", {type:"link", body:undefined, title:"title", url:"payload"});
        });

        it('takes everything from msg when the node allows it', async function() {
            const {send} = await loadOut({pushtype:"", title:""}, {deviceid:"_msg_"});
            await send({deviceid:"over1", topic:"over2", payload:"over3", pushtype:"link"});
            sinon.assert.calledWith(currentPB.push, "over1", {type:"link", body:undefined, title:"over2", url:"over3"});
        });
    });

    describe('output', function() {
        it('link', async function() {
            const {send} = await loadOut({pushtype:"link", title:"title"});
            await send({payload:"http://link", message:"message"});
            sinon.assert.calledWith(currentPB.push, "id", {type:"link", title:"title", url:"http://link", body:"message"});
        });

        [["an array", ["a", "b", "c"]], ["a JSON string", '["a","b","c"]']].forEach(function([name, payload]) {
            it('list from ' + name, async function() {
                const {send} = await loadOut({pushtype:"list", title:"title"});
                await send({payload:payload});
                sinon.assert.calledWith(currentPB.list, "id", "title", ["a", "b", "c"]);
            });
        });

        it('address', async function() {
            const {send} = await loadOut({pushtype:"address", title:"title"});
            await send({payload:"My Street 4"});
            sinon.assert.calledWith(currentPB.address, "id", "title", "My Street 4");
        });

        it('file', async function() {
            const {send} = await loadOut({pushtype:"file", title:"title"});
            const file = path.join(__dirname, "data.js");
            await send({payload:file});
            sinon.assert.calledWith(currentPB.file, "id", file, "title");
        });

        it('reports a file that does not exist', async function() {
            const {node, send} = await loadOut({pushtype:"file"});
            await send({payload:path.join(__dirname, "missing")});
            currentPB.file.called.should.be.false();
            node.error.calledWith("File does not exist!").should.be.true();
        });

        it('raw', async function() {
            const {send} = await loadOut();
            const raw = {type:'note', title:'title', body:'this is the note'};
            await send({pushtype:'_raw_', raw:raw});
            sinon.assert.calledWith(currentPB.push, "id", raw);
        });

        it('raw update', async function() {
            const {send} = await loadOut();
            const raw = {items:[{checked:false, text:'a'}]};
            await send({pushtype:'_rawupdate_', raw:raw, data:{iden:'id'}});
            sinon.assert.calledWith(currentPB.updatePush, "id", raw);
        });

        it('reports an API error', async function() {
            currentPB.note = (device, title, body, cb) => cb(new Error("refused"));
            const {node, send} = await loadOut();
            await send({payload:"my note"});
            node.error.calledWith("Unable to push note").should.be.true();
        });
    });

    describe('actions', function() {
        it('delete', async function() {
            const {send} = await loadOut({pushtype:"delete"}, {});
            await send({data:{iden:"delid"}});
            sinon.assert.calledWith(currentPB.deletePush, "delid");
        });

        it('dismiss', async function() {
            const {send} = await loadOut({pushtype:"dismissal"}, {});
            await send({data:{iden:"delid"}});
            sinon.assert.calledWith(currentPB.updatePush, "delid", {dismissed:true});
        });

        it('update list', async function() {
            const {send} = await loadOut({pushtype:"updatelist"}, {});
            await send({payload:[{}, {}, {}], data:{iden:"delid", type:"list"}});
            sinon.assert.calledWith(currentPB.updatePush, "delid", {items:[{}, {}, {}]});
        });
    });

    describe('input stream', function() {
        it('sends a pushed clipboard message', async function() {
            const {emit, received} = await loadIn();
            await emit("message", {type:"push", push:{type:"clip", body:"hello"}});
            received[0].should.have.property("pushtype", "clip");
            received[0].should.have.property("payload", "hello");
        });

        it('sends mirrored notifications and dismissals', async function() {
            const {emit, received} = await loadIn();
            await emit("message", {type:"push", push:data.mirror});
            await emit("message", {type:"push", push:data.dismissal});
            received.map(m => m.pushtype).should.deepEqual(["mirror", "dismissal"]);
            received[1].should.have.property("payload", "pjgzwwocCCy");
        });

        it('reports an unknown push type', async function() {
            const {emit, received} = await loadIn();
            await emit("message", {type:"push", push:{type:"unknown"}});
            helper.getNode("n1").error.calledWithMatch("unknown push type").should.be.true();
            received.should.have.length(0);
        });

        it('shows the stream status', async function() {
            const {node, emit} = await loadIn();
            await emit("connect");
            node.status.calledWithMatch({text:"connected"}).should.be.true();
            await emit("close");
            node.status.calledWithMatch({text:"disconnected"}).should.be.true();
            await emit("error", new Error("broken"));
            node.status.calledWithMatch({text:"error, see log"}).should.be.true();
        });

        it('closes the stream when unloaded', async function() {
            await loadIn();
            await helper.unload();
            currentPB.streamObj.close.calledOnce.should.be.true();
        });
    });

    describe('tickle', function() {
        async function tickle(reply, credentials) {
            const input = await loadIn(credentials);
            currentPB.history = (opts, cb) => cb(null, reply);
            await input.emit("message", {type:"tickle", subtype:"push"});
            return input.received;
        }

        [["note", "note", "title", "body"], ["link", "link", "title", "url"],
            ["address", "address", "title", "address"], ["file", "file", "filename", "fileurl"]
        ].forEach(function([name, pushtype, topic, payload]) {
            it(name, async function() {
                const [msg] = await tickle(getPushReply(name));
                msg.should.have.properties({pushtype:pushtype, topic:topic, payload:payload});
            });
        });

        it('list', async function() {
            const [msg] = await tickle(getPushReply('list'));
            msg.should.have.properties({pushtype:"list", topic:"title"});
            msg.payload.should.have.length(3);
        });

        it('delete', async function() {
            const [msg] = await tickle(getPushReply('delete'));
            msg.should.have.properties({pushtype:"delete", payload:"pjgzwwocCCy"});
        });

        it('dismissed', async function() {
            const reply = getPushReply('note');
            reply.pushes[0].dismissed = true;
            const [msg] = await tickle(reply);
            msg.should.have.property("pushtype", "dismissal");
        });

        it('only sends pushes that match the device filter', async function() {
            const reply = getReply();
            reply.pushes = ["a", "b", "c", undefined].map(source =>
                Object.assign({}, data.link, {source_device_iden:source, target_device_iden:undefined}));
            const received = await tickle(reply, {filters:["a", "b"]});
            received.map(m => m.data.source_device_iden).should.deepEqual(["a", "b", undefined]);
        });
    });
});